#![no_std]
pub mod errors;
pub mod math;
pub mod oracle;
pub mod types;

#[cfg(test)]
mod test;

use errors::Error;
use types::*;

use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::token::TokenClient;
use soroban_sdk::xdr::FromXdr;
use soroban_sdk::{
    contract, contractevent, contractimpl, vec, Address, Bytes, BytesN, Env, IntoVal, Symbol, Val,
    Vec,
};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderCreated {
    #[topic]
    pub order_id: u64,
    pub kind: Kind,
    pub token_in: Address,
    pub token_out: Address,
    pub amount_in: i128,
    pub remaining_in: i128,
    pub interval_secs: u64,
    pub next_run_at: u64,
    pub trigger_price: i128,
    pub trigger_dir: TriggerDir,
    pub expires_at: u64,
    pub max_slippage_bps: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderExecuted {
    #[topic]
    pub order_id: u64,
    pub token_in: Address,
    pub amount_in: i128,
    pub token_out: Address,
    pub amount_out: i128,
    pub min_out: i128,
    pub oracle_price: i128,
    pub next_run_at: u64,
    pub fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderCancelled {
    #[topic]
    pub order_id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultPaused {
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    pub asset: Address,
    pub amount: i128,
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn __constructor(
        env: Env,
        owner: Address,
        quote_asset: Address,
        router: Address,
        oracle: Address,
        max_slippage_bps: u32,
        max_oracle_age_secs: u64,
        keeper_fee_bps: u32,
    ) -> Result<(), Error> {
        if max_slippage_bps > MAX_SLIPPAGE_BPS {
            return Err(Error::InvalidSlippage);
        }
        if max_oracle_age_secs == 0 || max_oracle_age_secs > MAX_ORACLE_AGE_SECS {
            return Err(Error::InvalidAmount);
        }
        if keeper_fee_bps > MAX_KEEPER_FEE_BPS {
            return Err(Error::InvalidKeeperFee);
        }
        let config = Config {
            owner,
            xlm: Address::from_str(&env, XLM_SAC_TESTNET),
            quote_asset,
            router,
            oracle,
            max_slippage_bps,
            max_oracle_age_secs,
            keeper_fee_bps,
            paused: false,
        };
        env.storage().persistent().set(&DataKey::Config, &config);
        env.storage().persistent().set(&DataKey::NextOrderId, &1u64);
        env.storage()
            .persistent()
            .set(&DataKey::OrderIds, &Vec::<u64>::new(&env));
        Self::bump_all(&env);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Owner functions
    // ------------------------------------------------------------------

    pub fn deposit(env: Env, asset: Address, amount: i128) -> Result<(), Error> {
        let config = Self::load_config(&env);
        config.owner.require_auth();
        Self::check_single_asset(&config, &asset)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let me = env.current_contract_address();
        TokenClient::new(&env, &asset).transfer(&config.owner, &me, &amount);
        Ok(())
    }

    pub fn withdraw(env: Env, asset: Address, amount: i128) -> Result<(), Error> {
        let config = Self::load_config(&env);
        config.owner.require_auth();
        Self::check_single_asset(&config, &asset)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let me = env.current_contract_address();
        TokenClient::new(&env, &asset).transfer(&me, &config.owner, &amount);
        Withdrawn { asset, amount }.publish(&env);
        Ok(())
    }

    pub fn create_dca(
        env: Env,
        token_in: Address,
        token_out: Address,
        amount_per_run: i128,
        total_budget: i128,
        interval_secs: u64,
        max_slippage_bps: u32,
    ) -> Result<u64, Error> {
        let config = Self::load_config(&env);
        config.owner.require_auth();
        Self::check_pair(&config, &token_in, &token_out)?;
        if amount_per_run < MIN_ORDER_AMOUNT {
            return Err(Error::InvalidAmount);
        }
        if total_budget < amount_per_run {
            return Err(Error::InvalidAmount);
        }
        if interval_secs < MIN_INTERVAL_SECS {
            return Err(Error::InvalidInterval);
        }
        Self::check_slippage(&config, max_slippage_bps)?;

        let now = env.ledger().timestamp();
        let next_run_at = now.checked_add(interval_secs).ok_or(Error::MathOverflow)?;
        let id = Self::load_next_order_id(&env);
        let order = Order {
            id,
            kind: Kind::Dca,
            token_in: token_in.clone(),
            token_out: token_out.clone(),
            amount_in: amount_per_run,
            remaining_in: total_budget,
            interval_secs,
            next_run_at,
            trigger_price: 0,
            trigger_dir: TriggerDir::Above,
            expires_at: 0,
            max_slippage_bps,
            status: Status::Active,
            created_at: now,
        };
        Self::save_order(&env, &order);
        Self::store_next_order_id(&env, id);
        Self::append_order_id(&env, id);

        OrderCreated {
            order_id: id,
            kind: Kind::Dca,
            token_in,
            token_out,
            amount_in: order.amount_in,
            remaining_in: order.remaining_in,
            interval_secs,
            next_run_at,
            trigger_price: 0,
            trigger_dir: TriggerDir::Above,
            expires_at: 0,
            max_slippage_bps,
        }
        .publish(&env);
        Ok(id)
    }

    pub fn create_trigger(
        env: Env,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
        trigger_price: i128,
        direction: TriggerDir,
        expires_at: u64,
        max_slippage_bps: u32,
    ) -> Result<u64, Error> {
        let config = Self::load_config(&env);
        config.owner.require_auth();
        Self::check_pair(&config, &token_in, &token_out)?;
        if amount_in < MIN_ORDER_AMOUNT {
            return Err(Error::InvalidAmount);
        }
        if trigger_price <= 0 {
            return Err(Error::InvalidAmount);
        }
        let now = env.ledger().timestamp();
        if expires_at != 0 && expires_at <= now {
            return Err(Error::Expired);
        }
        Self::check_slippage(&config, max_slippage_bps)?;

        let id = Self::load_next_order_id(&env);
        let order = Order {
            id,
            kind: Kind::Trigger,
            token_in: token_in.clone(),
            token_out: token_out.clone(),
            amount_in,
            remaining_in: amount_in,
            interval_secs: 0,
            next_run_at: 0,
            trigger_price,
            trigger_dir: direction,
            expires_at,
            max_slippage_bps,
            status: Status::Active,
            created_at: now,
        };
        Self::save_order(&env, &order);
        Self::store_next_order_id(&env, id);
        Self::append_order_id(&env, id);

        OrderCreated {
            order_id: id,
            kind: Kind::Trigger,
            token_in,
            token_out,
            amount_in,
            remaining_in: amount_in,
            interval_secs: 0,
            next_run_at: 0,
            trigger_price,
            trigger_dir: direction,
            expires_at,
            max_slippage_bps,
        }
        .publish(&env);
        Ok(id)
    }

    pub fn cancel_order(env: Env, order_id: u64) -> Result<(), Error> {
        let config = Self::load_config(&env);
        config.owner.require_auth();
        let mut order = Self::load_order(&env, order_id)?;
        if order.status != Status::Active {
            return Err(Error::OrderNotActive);
        }
        order.status = Status::Cancelled;
        Self::save_order(&env, &order);
        OrderCancelled { order_id }.publish(&env);
        Ok(())
    }

    pub fn set_paused(env: Env, paused: bool) -> Result<(), Error> {
        let mut config = Self::load_config(&env);
        config.owner.require_auth();
        config.paused = paused;
        Self::save_config(&env, &config);
        VaultPaused { paused }.publish(&env);
        Ok(())
    }

    pub fn set_max_slippage(env: Env, bps: u32) -> Result<(), Error> {
        let mut config = Self::load_config(&env);
        config.owner.require_auth();
        if bps > MAX_SLIPPAGE_BPS {
            return Err(Error::InvalidSlippage);
        }
        config.max_slippage_bps = bps;
        Self::save_config(&env, &config);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Open execute path (no auth by design)
    // ------------------------------------------------------------------

    /// Execute one DCA run or one trigger order. Any caller may call this.
    /// The caller supplies `fee_to` (the keeper bounty address), `order_id`,
    /// `min_out` and `swap_chain_xdr`. The vault checks every rule and calls the
    /// fixed router. A fixed fee share of the swap output goes to `fee_to`.
    pub fn execute(
        env: Env,
        fee_to: Address,
        order_id: u64,
        min_out: i128,
        swap_chain_xdr: Bytes,
    ) -> Result<i128, Error> {
        let config = Self::load_config(&env);
        if config.paused {
            return Err(Error::Paused);
        }
        // Re-entrancy guard: an in-flight execute must not be entered again from
        // a token or pool callback. A failed call reverts this flag with the rest
        // of the transaction state.
        if env
            .storage()
            .instance()
            .get::<DataKey, bool>(&DataKey::Locked)
            .unwrap_or(false)
        {
            return Err(Error::Reentrancy);
        }
        env.storage().instance().set(&DataKey::Locked, &true);
        let mut order = Self::load_order(&env, order_id)?;
        if order.status != Status::Active {
            return Err(Error::OrderNotActive);
        }
        let sell_xlm = Self::check_pair(&config, &order.token_in, &order.token_out)?;

        // Timing and budget checks.
        let now = env.ledger().timestamp();
        match order.kind {
            Kind::Dca => {
                if now < order.next_run_at {
                    return Err(Error::NotDue);
                }
                if order.remaining_in < order.amount_in {
                    return Err(Error::OrderExhausted);
                }
            }
            Kind::Trigger => {
                if order.expires_at != 0 && now > order.expires_at {
                    return Err(Error::Expired);
                }
            }
        }

        // Oracle price: used for the trigger test and for the slippage floor.
        let (price7, updated_at) = oracle::read_price_7(&env, &config.oracle)?;
        oracle::ensure_fresh(now, updated_at, config.max_oracle_age_secs)?;
        if order.kind == Kind::Trigger {
            let met = match order.trigger_dir {
                TriggerDir::Above => price7 >= order.trigger_price,
                TriggerDir::Below => price7 <= order.trigger_price,
            };
            if !met {
                return Err(Error::TriggerNotMet);
            }
        }

        // Slippage floor check. The vault cap also limits orders created before a
        // lower cap was set with set_max_slippage.
        let slippage_bps = if order.max_slippage_bps < config.max_slippage_bps {
            order.max_slippage_bps
        } else {
            config.max_slippage_bps
        };
        let floor = math::oracle_floor(order.amount_in, price7, sell_xlm, slippage_bps)?;
        if min_out <= 0 {
            return Err(Error::InvalidAmount);
        }
        if min_out < floor {
            return Err(Error::SlippageTooHigh);
        }

        // The vault must hold `amount_in` of `token_in`.
        let me = env.current_contract_address();
        let token_in_client = TokenClient::new(&env, &order.token_in);
        if token_in_client.balance(&me) < order.amount_in {
            return Err(Error::InsufficientBalance);
        }

        // Decode the Aquarius swap chain (spike S1/S4) and check every hop: the
        // chain must start with order.token_in, link hop by hop, end with
        // order.token_out and stay short.
        let chain: Vec<(Vec<Address>, BytesN<32>, Address)> =
            FromXdr::from_xdr(&env, &swap_chain_xdr).map_err(|_| Error::InvalidSwapChain)?;
        Self::validate_swap_chain(&chain, &order.token_in, &order.token_out)?;

        // Read balances before the router call and before the auth entry.
        let token_out_client = TokenClient::new(&env, &order.token_out);
        let balance_before = token_out_client.balance(&me);

        // Effects first: update and save the order before the external call. If
        // the router call or the received check fails, the whole transaction
        // reverts, including this state update.
        match order.kind {
            Kind::Dca => {
                order.remaining_in = order
                    .remaining_in
                    .checked_sub(order.amount_in)
                    .ok_or(Error::MathOverflow)?;
                order.next_run_at = order
                    .next_run_at
                    .checked_add(order.interval_secs)
                    .ok_or(Error::MathOverflow)?;
                if order.remaining_in < order.amount_in {
                    order.status = Status::Completed;
                }
            }
            Kind::Trigger => {
                order.status = Status::Completed;
            }
        }
        Self::save_order(&env, &order);

        // Aquarius router auth step (spike S1). The router calls
        // `token_in.transfer(vault, router, amount_in)` deeper in the call stack,
        // so the vault must authorize that exact call. This entry applies to the
        // next contract call only: keep it immediately before the router call.
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: order.token_in.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args: vec![
                        &env,
                        me.clone().into_val(&env),
                        config.router.clone().into_val(&env),
                        order.amount_in.into_val(&env),
                    ],
                },
                sub_invocations: vec![&env],
            }),
        ]);

        // Call Aquarius `swap_chained(user, swaps_chain, token_in, in_amount, out_min)`.
        let router_args: Vec<Val> = vec![
            &env,
            me.clone().into_val(&env),
            chain.into_val(&env),
            order.token_in.clone().into_val(&env),
            (order.amount_in as u128).into_val(&env),
            (min_out as u128).into_val(&env),
        ];
        let _router_out: u128 = env.invoke_contract(
            &config.router,
            &Symbol::new(&env, "swap_chained"),
            router_args,
        );

        // Measure what the vault actually received.
        let balance_after = token_out_client.balance(&me);
        let received = balance_after
            .checked_sub(balance_before)
            .ok_or(Error::MathOverflow)?;
        if received < min_out {
            return Err(Error::RouterResultBelowMin);
        }

        // Keeper fee, paid in `token_out` from the swap output to the address
        // the caller names. The share is fixed at factory deploy and capped.
        // The owner must still receive at least the oracle floor after the fee.
        let fee = received
            .checked_mul(config.keeper_fee_bps as i128)
            .ok_or(Error::MathOverflow)?
            .checked_div(10_000)
            .ok_or(Error::MathOverflow)?;
        let net = received.checked_sub(fee).ok_or(Error::MathOverflow)?;
        if net < floor {
            return Err(Error::SlippageTooHigh);
        }
        if fee > 0 {
            token_out_client.transfer(&me, &fee_to, &fee);
        }

        env.storage().instance().set(&DataKey::Locked, &false);
        Self::bump_all(&env);

        OrderExecuted {
            order_id: order.id,
            token_in: order.token_in.clone(),
            amount_in: order.amount_in,
            token_out: order.token_out.clone(),
            amount_out: net,
            min_out,
            oracle_price: price7,
            next_run_at: order.next_run_at,
            fee,
        }
        .publish(&env);
        Ok(net)
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    pub fn get_config(env: Env) -> Config {
        Self::load_config(&env)
    }

    pub fn get_order(env: Env, order_id: u64) -> Result<Order, Error> {
        Self::load_order(&env, order_id)
    }

    pub fn list_orders(env: Env) -> Vec<Order> {
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::OrderIds)
            .unwrap_or_else(|| Vec::new(&env));
        let mut orders = Vec::new(&env);
        for id in ids.iter() {
            if let Some(order) = env
                .storage()
                .persistent()
                .get::<DataKey, Order>(&DataKey::Order(id))
            {
                orders.push_back(order);
            }
        }
        orders
    }

    pub fn next_order_id(env: Env) -> u64 {
        Self::load_next_order_id(&env)
    }
}

impl Vault {
    fn load_config(env: &Env) -> Config {
        env.storage()
            .persistent()
            .get(&DataKey::Config)
            .expect("config not set")
    }

    fn save_config(env: &Env, config: &Config) {
        env.storage().persistent().set(&DataKey::Config, config);
        Self::bump(env, &DataKey::Config);
    }

    fn load_order(env: &Env, order_id: u64) -> Result<Order, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Order(order_id))
            .ok_or(Error::OrderNotFound)
    }

    fn save_order(env: &Env, order: &Order) {
        let key = DataKey::Order(order.id);
        env.storage().persistent().set(&key, order);
        Self::bump(env, &key);
    }

    fn load_next_order_id(env: &Env) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::NextOrderId)
            .unwrap_or(1)
    }

    fn store_next_order_id(env: &Env, id: u64) {
        env.storage()
            .persistent()
            .set(&DataKey::NextOrderId, &(id + 1));
        Self::bump(env, &DataKey::NextOrderId);
    }

    fn append_order_id(env: &Env, id: u64) {
        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::OrderIds)
            .unwrap_or_else(|| Vec::new(env));
        ids.push_back(id);
        env.storage().persistent().set(&DataKey::OrderIds, &ids);
        Self::bump(env, &DataKey::OrderIds);
    }

    fn bump(env: &Env, key: &DataKey) {
        env.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
    }

    fn bump_all(env: &Env) {
        Self::bump(env, &DataKey::Config);
        Self::bump(env, &DataKey::NextOrderId);
        Self::bump(env, &DataKey::OrderIds);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
    }

    /// Check an Aquarius swap chain without trusting the caller: at most
    /// MAX_SWAP_HOPS hops, each hop is a two-token pool that contains the
    /// incoming token and the hop output token, hops link in order, the chain
    /// starts with `token_in` and ends with `token_out`.
    fn validate_swap_chain(
        chain: &Vec<(Vec<Address>, BytesN<32>, Address)>,
        token_in: &Address,
        token_out: &Address,
    ) -> Result<(), Error> {
        if chain.is_empty() || chain.len() > MAX_SWAP_HOPS {
            return Err(Error::InvalidSwapChain);
        }
        let mut current = token_in.clone();
        for hop in chain.iter() {
            let (tokens, _pool_index, hop_out) = hop;
            if tokens.len() != 2 || current == hop_out {
                return Err(Error::InvalidSwapChain);
            }
            let mut has_current = false;
            let mut has_out = false;
            for token in tokens.iter() {
                if token == current {
                    has_current = true;
                }
                if token == hop_out {
                    has_out = true;
                }
            }
            if !has_current || !has_out {
                return Err(Error::InvalidSwapChain);
            }
            current = hop_out;
        }
        if &current != token_out {
            return Err(Error::InvalidSwapChain);
        }
        Ok(())
    }

    fn check_pair(config: &Config, token_in: &Address, token_out: &Address) -> Result<bool, Error> {
        let is_pair = (token_in == &config.xlm && token_out == &config.quote_asset)
            || (token_in == &config.quote_asset && token_out == &config.xlm);
        if !is_pair {
            return Err(Error::UnsupportedAsset);
        }
        Ok(token_in == &config.xlm)
    }

    fn check_single_asset(config: &Config, asset: &Address) -> Result<(), Error> {
        if asset == &config.xlm || asset == &config.quote_asset {
            Ok(())
        } else {
            Err(Error::UnsupportedAsset)
        }
    }

    fn check_slippage(config: &Config, bps: u32) -> Result<(), Error> {
        if bps > config.max_slippage_bps || bps > MAX_SLIPPAGE_BPS {
            return Err(Error::InvalidSlippage);
        }
        Ok(())
    }
}
