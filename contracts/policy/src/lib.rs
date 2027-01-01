#![no_std]

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod test;

use soroban_sdk::auth::{Context, ContractContext};
use soroban_sdk::token::TokenClient;
use soroban_sdk::xdr::FromXdr;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, vec, Address, Bytes,
    BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

/// Testnet-only prototype wired to OpenZeppelin's `Policy` trait in tests. No deploy,
/// no real funds.
pub const MIN_ORDER_AMOUNT: i128 = 10_000_000;
pub const MIN_INTERVAL_SECS: u64 = 60;
pub const MAX_SLIPPAGE_BPS: u32 = 200;
pub const MAX_KEEPER_FEE_BPS: u32 = 100;
pub const MAX_ORACLE_AGE_SECS: u64 = 300;
pub const MAX_SWAP_HOPS: u32 = 4;
pub const ORACLE_DECIMALS: u32 = 7;
pub const TIME_FUTURE_TOLERANCE: u64 = 60;

/// Native XLM SAC and official testnet USDC SAC on Stellar testnet.
/// The constructor pins both, so this prototype cannot use a mainnet pair.
pub const TESTNET_XLM_SAC: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
pub const TESTNET_USDC_SAC: &str = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

const TTL_EXTEND_TO_LEDGERS: u32 = 518_400;
const TTL_THRESHOLD_LEDGERS: u32 = 120_960;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    RuleNotFound = 2,
    RuleNotActive = 3,
    RuleAlreadyActive = 4,
    NotDue = 5,
    Expired = 6,
    StaleOracle = 7,
    SlippageTooHigh = 8,
    InvalidAmount = 9,
    InvalidInterval = 10,
    UnsupportedAsset = 11,
    InsufficientBalance = 12,
    MathOverflow = 13,
    InvalidSlippage = 14,
    InvalidTarget = 15,
    InvalidFunction = 16,
    InvalidSwapChain = 17,
    Reentrancy = 18,
    InvalidAccount = 19,
    InvalidKeeperFee = 20,
    InvalidFeeToken = 21,
    InvalidFeeRecipient = 22,
    FeeAboveCap = 23,
    FeeNotAvailable = 24,
    AlreadyInstalled = 25,
    NotInstalled = 26,
    InvalidContext = 27,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyConfig {
    /// The smart account that holds funds and authorizes rule changes.
    pub account: Address,
    pub xlm: Address,
    pub quote_asset: Address,
    pub router: Address,
    pub oracle: Address,
    pub max_slippage_bps: u32,
    pub max_oracle_age_secs: u64,
    pub keeper_fee_bps: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RuleStatus {
    Active = 0,
    Cancelled = 1,
    Completed = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DcaRule {
    pub token_in: Address,
    pub token_out: Address,
    pub amount_in: i128,
    pub remaining_in: i128,
    pub interval_secs: u64,
    pub next_run_at: u64,
    pub expires_at: u64,
    pub max_slippage_bps: u32,
    /// The only fee recipient this rule allows.
    pub keeper_fee_to: Address,
    pub status: RuleStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingFee {
    pub token: Address,
    pub recipient: Address,
    pub max_amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    Rule,
    PendingFee,
    Paused,
    Locked,
    InstalledSwapRule,
    InstalledFeeRule(Address),
}

/// SEP-40 oracle asset key. Matches the Autopilot oracle's type layout.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// One DCA rule policy for a single OpenZeppelin smart account.
///
/// The smart account holds the funds. The owner authorizes rule changes through
/// the smart account address. The policy implements OpenZeppelin's `Policy`
/// trait so the account's own authorization path calls it for the router swap
/// and for a bounded keeper fee transfer. It is still a testnet-only prototype:
/// do not deploy this contract as is.
#[contract]
pub struct SmartAccountDcaPolicy;

#[contractimpl]
impl SmartAccountDcaPolicy {
    pub fn __constructor(
        env: Env,
        account: Address,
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
        let testnet_usdc = Address::from_str(&env, TESTNET_USDC_SAC);
        if quote_asset != testnet_usdc {
            return Err(Error::UnsupportedAsset);
        }
        let config = PolicyConfig {
            account,
            xlm: Address::from_str(&env, TESTNET_XLM_SAC),
            quote_asset,
            router,
            oracle,
            max_slippage_bps,
            max_oracle_age_secs,
            keeper_fee_bps,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::Paused, &false);
        env.storage().instance().set(&DataKey::Locked, &false);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Smart-account rule actions (require the account address)
    // ------------------------------------------------------------------

    /// Create one DCA rule. A second active rule is rejected; a previous
    /// cancelled or completed rule may be replaced.
    #[allow(clippy::too_many_arguments)]
    pub fn create_dca(
        env: Env,
        token_in: Address,
        token_out: Address,
        amount_per_run: i128,
        total_budget: i128,
        interval_secs: u64,
        max_slippage_bps: u32,
        expires_at: u64,
        keeper_fee_to: Address,
    ) -> Result<(), Error> {
        let config = Self::load_config(&env);
        config.account.require_auth();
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
        if max_slippage_bps > config.max_slippage_bps {
            return Err(Error::InvalidSlippage);
        }
        let now = env.ledger().timestamp();
        if expires_at != 0 && expires_at <= now {
            return Err(Error::Expired);
        }
        if keeper_fee_to == config.account || keeper_fee_to == env.current_contract_address() {
            return Err(Error::InvalidFeeRecipient);
        }
        if let Some(rule) = Self::maybe_load_rule(&env) {
            if rule.status == RuleStatus::Active {
                return Err(Error::RuleAlreadyActive);
            }
        }
        let next_run_at = now.checked_add(interval_secs).ok_or(Error::MathOverflow)?;
        let rule = DcaRule {
            token_in,
            token_out,
            amount_in: amount_per_run,
            remaining_in: total_budget,
            interval_secs,
            next_run_at,
            expires_at,
            max_slippage_bps,
            keeper_fee_to,
            status: RuleStatus::Active,
        };
        Self::save_rule(&env, &rule);
        Ok(())
    }

    pub fn cancel_rule(env: Env) -> Result<(), Error> {
        let config = Self::load_config(&env);
        config.account.require_auth();
        let mut rule = Self::load_rule(&env)?;
        if rule.status != RuleStatus::Active {
            return Err(Error::RuleNotActive);
        }
        rule.status = RuleStatus::Cancelled;
        Self::save_rule(&env, &rule);
        Ok(())
    }

    pub fn set_paused(env: Env, paused: bool) -> Result<(), Error> {
        let config = Self::load_config(&env);
        config.account.require_auth();
        env.storage().instance().set(&DataKey::Paused, &paused);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    pub fn get_config(env: Env) -> PolicyConfig {
        Self::load_config(&env)
    }

    pub fn get_rule(env: Env) -> Option<DcaRule> {
        Self::maybe_load_rule(&env)
    }

    pub fn get_pending_fee(env: Env) -> Option<PendingFee> {
        env.storage().persistent().get(&DataKey::PendingFee)
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }
}

#[contractimpl]
impl Policy for SmartAccountDcaPolicy {
    type AccountParams = Val;

    fn enforce(
        e: &Env,
        context: Context,
        _authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        if let Err(err) = Self::enforce_policy(e, context, &context_rule, &smart_account) {
            panic_with_error!(e, err);
        }
    }

    fn install(
        e: &Env,
        _install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        if let Err(err) = Self::install_policy(e, &context_rule, &smart_account) {
            panic_with_error!(e, err);
        }
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        if let Err(err) = Self::uninstall_policy(e, &context_rule, &smart_account) {
            panic_with_error!(e, err);
        }
    }
}

impl SmartAccountDcaPolicy {
    fn install_policy(
        env: &Env,
        context_rule: &ContextRule,
        smart_account: &Address,
    ) -> Result<(), Error> {
        let config = Self::load_config(env);
        if smart_account != &config.account {
            return Err(Error::InvalidAccount);
        }
        smart_account.require_auth();
        let key = match &context_rule.context_type {
            ContextRuleType::CallContract(target) if target == &config.router => {
                DataKey::InstalledSwapRule
            }
            ContextRuleType::CallContract(target)
                if target == &config.xlm || target == &config.quote_asset =>
            {
                DataKey::InstalledFeeRule(target.clone())
            }
            _ => return Err(Error::InvalidContext),
        };
        if env.storage().instance().has(&key) {
            return Err(Error::AlreadyInstalled);
        }
        env.storage().instance().set(&key, &context_rule.id);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
        Ok(())
    }

    fn uninstall_policy(
        env: &Env,
        context_rule: &ContextRule,
        smart_account: &Address,
    ) -> Result<(), Error> {
        let config = Self::load_config(env);
        if smart_account != &config.account {
            return Err(Error::InvalidAccount);
        }
        smart_account.require_auth();
        let key = match &context_rule.context_type {
            ContextRuleType::CallContract(target) if target == &config.router => {
                DataKey::InstalledSwapRule
            }
            ContextRuleType::CallContract(target)
                if target == &config.xlm || target == &config.quote_asset =>
            {
                DataKey::InstalledFeeRule(target.clone())
            }
            _ => return Err(Error::NotInstalled),
        };
        let installed: Option<u32> = env.storage().instance().get(&key);
        if installed != Some(context_rule.id) {
            return Err(Error::NotInstalled);
        }
        env.storage().instance().remove(&key);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
        Ok(())
    }

    fn enforce_policy(
        env: &Env,
        context: Context,
        context_rule: &ContextRule,
        smart_account: &Address,
    ) -> Result<(), Error> {
        let config = Self::load_config(env);
        if smart_account != &config.account {
            return Err(Error::InvalidAccount);
        }
        smart_account.require_auth();
        let Context::Contract(ContractContext {
            contract,
            fn_name,
            args,
        }) = context
        else {
            return Err(Error::InvalidContext);
        };
        if contract == config.router {
            let installed: u32 = env
                .storage()
                .instance()
                .get(&DataKey::InstalledSwapRule)
                .ok_or(Error::NotInstalled)?;
            if installed != context_rule.id
                || context_rule.context_type != ContextRuleType::CallContract(config.router.clone())
            {
                return Err(Error::InvalidContext);
            }
            if fn_name != Symbol::new(env, "swap_chained") {
                return Err(Error::InvalidFunction);
            }
            if args.len() != 5 {
                return Err(Error::InvalidContext);
            }
            let user: Address = Self::context_arg(env, &args, 0)?;
            let swap_chain_xdr: Bytes = Self::context_arg(env, &args, 1)?;
            let token_in: Address = Self::context_arg(env, &args, 2)?;
            let in_amount_u: u128 = Self::context_arg(env, &args, 3)?;
            let min_out_u: u128 = Self::context_arg(env, &args, 4)?;
            let in_amount = i128::try_from(in_amount_u).map_err(|_| Error::InvalidAmount)?;
            let min_out = i128::try_from(min_out_u).map_err(|_| Error::InvalidAmount)?;
            Self::enforce_swap(
                env,
                &config,
                &user,
                &contract,
                &fn_name,
                &swap_chain_xdr,
                &token_in,
                in_amount,
                min_out,
            )
        } else if contract == config.xlm || contract == config.quote_asset {
            let key = DataKey::InstalledFeeRule(contract.clone());
            let installed: u32 = env
                .storage()
                .instance()
                .get(&key)
                .ok_or(Error::NotInstalled)?;
            if installed != context_rule.id
                || context_rule.context_type != ContextRuleType::CallContract(contract.clone())
            {
                return Err(Error::InvalidContext);
            }
            if fn_name != Symbol::new(env, "transfer") {
                return Err(Error::InvalidFunction);
            }
            if args.len() != 3 {
                return Err(Error::InvalidContext);
            }
            let from: Address = Self::context_arg(env, &args, 0)?;
            let recipient: Address = Self::context_arg(env, &args, 1)?;
            let amount: i128 = Self::context_arg(env, &args, 2)?;
            Self::enforce_fee(env, &config, &from, &contract, &recipient, amount)
        } else {
            Err(Error::InvalidTarget)
        }
    }

    fn context_arg<T: TryFromVal<Env, Val>>(
        env: &Env,
        args: &Vec<Val>,
        index: u32,
    ) -> Result<T, Error> {
        let value = args.get(index).ok_or(Error::InvalidContext)?;
        T::try_from_val(env, &value).map_err(|_| Error::InvalidContext)
    }

    #[allow(clippy::too_many_arguments)]
    fn enforce_swap(
        env: &Env,
        config: &PolicyConfig,
        user: &Address,
        target: &Address,
        fn_name: &Symbol,
        swap_chain_xdr: &Bytes,
        token_in: &Address,
        in_amount: i128,
        min_out: i128,
    ) -> Result<(), Error> {
        if env
            .storage()
            .instance()
            .get::<DataKey, bool>(&DataKey::Paused)
            .unwrap_or(false)
        {
            return Err(Error::Paused);
        }
        if env
            .storage()
            .instance()
            .get::<DataKey, bool>(&DataKey::Locked)
            .unwrap_or(false)
        {
            return Err(Error::Reentrancy);
        }
        env.storage().instance().set(&DataKey::Locked, &true);

        let mut rule = Self::load_rule(env)?;
        if rule.status != RuleStatus::Active {
            return Err(Error::RuleNotActive);
        }
        let now = env.ledger().timestamp();
        if rule.expires_at != 0 && now > rule.expires_at {
            return Err(Error::Expired);
        }
        if now < rule.next_run_at {
            return Err(Error::NotDue);
        }
        if user != &config.account {
            return Err(Error::InvalidAccount);
        }
        if target != &config.router {
            return Err(Error::InvalidTarget);
        }
        if fn_name != &Symbol::new(env, "swap_chained") {
            return Err(Error::InvalidFunction);
        }
        if token_in != &rule.token_in {
            return Err(Error::InvalidSwapChain);
        }
        if in_amount != rule.amount_in {
            return Err(Error::InvalidAmount);
        }
        let sell_xlm = Self::check_pair(config, &rule.token_in, &rule.token_out)?;

        let (price7, updated_at) = Self::read_price_7(env, &config.oracle)?;
        Self::ensure_fresh(now, updated_at, config.max_oracle_age_secs)?;

        let floor = Self::oracle_floor(rule.amount_in, price7, sell_xlm, rule.max_slippage_bps)?;
        if min_out <= 0 {
            return Err(Error::InvalidAmount);
        }
        if min_out < floor {
            return Err(Error::SlippageTooHigh);
        }
        let fee_cap = min_out
            .checked_mul(config.keeper_fee_bps as i128)
            .ok_or(Error::MathOverflow)?
            / 10_000;
        let net_after_fee = min_out.checked_sub(fee_cap).ok_or(Error::MathOverflow)?;
        if net_after_fee < floor {
            return Err(Error::SlippageTooHigh);
        }

        let balance = TokenClient::new(env, &rule.token_in).balance(&config.account);
        if balance < rule.amount_in {
            return Err(Error::InsufficientBalance);
        }

        let chain: Vec<(Vec<Address>, BytesN<32>, Address)> =
            FromXdr::from_xdr(env, swap_chain_xdr).map_err(|_| Error::InvalidSwapChain)?;
        Self::validate_swap_chain(&chain, &rule.token_in, &rule.token_out)?;

        rule.remaining_in = rule
            .remaining_in
            .checked_sub(rule.amount_in)
            .ok_or(Error::MathOverflow)?;
        rule.next_run_at = rule
            .next_run_at
            .checked_add(rule.interval_secs)
            .ok_or(Error::MathOverflow)?;
        if rule.remaining_in < rule.amount_in {
            rule.status = RuleStatus::Completed;
        }
        Self::save_rule(env, &rule);
        if fee_cap > 0 {
            let pending = PendingFee {
                token: rule.token_out.clone(),
                recipient: rule.keeper_fee_to.clone(),
                max_amount: fee_cap,
            };
            env.storage()
                .persistent()
                .set(&DataKey::PendingFee, &pending);
            env.storage().persistent().extend_ttl(
                &DataKey::PendingFee,
                TTL_THRESHOLD_LEDGERS,
                TTL_EXTEND_TO_LEDGERS,
            );
        } else {
            env.storage().persistent().remove(&DataKey::PendingFee);
        }
        env.storage().instance().set(&DataKey::Locked, &false);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
        Ok(())
    }

    fn enforce_fee(
        env: &Env,
        config: &PolicyConfig,
        from: &Address,
        token: &Address,
        recipient: &Address,
        amount: i128,
    ) -> Result<(), Error> {
        if from != &config.account {
            return Err(Error::InvalidAccount);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let pending: PendingFee = env
            .storage()
            .persistent()
            .get(&DataKey::PendingFee)
            .ok_or(Error::FeeNotAvailable)?;
        if token != &pending.token {
            return Err(Error::InvalidFeeToken);
        }
        if recipient != &pending.recipient {
            return Err(Error::InvalidFeeRecipient);
        }
        if amount > pending.max_amount {
            return Err(Error::FeeAboveCap);
        }
        env.storage().persistent().remove(&DataKey::PendingFee);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
        Ok(())
    }

    fn load_config(env: &Env) -> PolicyConfig {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .expect("config not set")
    }

    fn maybe_load_rule(env: &Env) -> Option<DcaRule> {
        env.storage().persistent().get(&DataKey::Rule)
    }

    fn load_rule(env: &Env) -> Result<DcaRule, Error> {
        Self::maybe_load_rule(env).ok_or(Error::RuleNotFound)
    }

    fn save_rule(env: &Env, rule: &DcaRule) {
        env.storage().persistent().set(&DataKey::Rule, rule);
        env.storage().persistent().extend_ttl(
            &DataKey::Rule,
            TTL_THRESHOLD_LEDGERS,
            TTL_EXTEND_TO_LEDGERS,
        );
    }

    fn check_pair(config: &PolicyConfig, token_in: &Address, token_out: &Address) -> Result<bool, Error> {
        let is_pair = (token_in == &config.xlm && token_out == &config.quote_asset)
            || (token_in == &config.quote_asset && token_out == &config.xlm);
        if !is_pair {
            return Err(Error::UnsupportedAsset);
        }
        Ok(token_in == &config.xlm)
    }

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

    fn read_price_7(env: &Env, oracle: &Address) -> Result<(i128, u64), Error> {
        let decimals = match env.try_invoke_contract::<u32, soroban_sdk::Error>(
            oracle,
            &Symbol::new(env, "decimals"),
            vec![env],
        ) {
            Ok(Ok(d)) => d,
            _ => return Err(Error::StaleOracle),
        };
        let args = vec![env, Asset::Other(Symbol::new(env, "XLM")).into_val(env)];
        let price_data = match env.try_invoke_contract::<Option<PriceData>, soroban_sdk::Error>(
            oracle,
            &Symbol::new(env, "lastprice"),
            args,
        ) {
            Ok(Ok(data)) => data.ok_or(Error::StaleOracle)?,
            _ => return Err(Error::StaleOracle),
        };
        if price_data.price <= 0 {
            return Err(Error::InvalidAmount);
        }
        let price7 = normalize_price(price_data.price, decimals)?;
        if price7 <= 0 {
            return Err(Error::InvalidAmount);
        }
        Ok((price7, price_data.timestamp))
    }

    fn ensure_fresh(now: u64, updated_at: u64, max_age_secs: u64) -> Result<(), Error> {
        if updated_at > now.saturating_add(TIME_FUTURE_TOLERANCE) {
            return Err(Error::StaleOracle);
        }
        if now > updated_at && now - updated_at > max_age_secs {
            return Err(Error::StaleOracle);
        }
        Ok(())
    }

    fn oracle_floor(
        amount_in: i128,
        price7: i128,
        sell_xlm: bool,
        slippage_bps: u32,
    ) -> Result<i128, Error> {
        if slippage_bps > MAX_SLIPPAGE_BPS {
            return Err(Error::InvalidSlippage);
        }
        let expected = expected_out(amount_in, price7, sell_xlm)?;
        let keep = 10_000i128 - slippage_bps as i128;
        expected
            .checked_mul(keep)
            .ok_or(Error::MathOverflow)?
            .checked_div(10_000)
            .ok_or(Error::MathOverflow)
    }
}

fn pow10(exp: u32) -> Result<i128, Error> {
    if exp > 38 {
        return Err(Error::MathOverflow);
    }
    10i128.checked_pow(exp).ok_or(Error::MathOverflow)
}

fn normalize_price(raw_price: i128, decimals: u32) -> Result<i128, Error> {
    if raw_price <= 0 {
        return Err(Error::InvalidAmount);
    }
    if decimals >= ORACLE_DECIMALS {
        let factor = pow10(decimals - ORACLE_DECIMALS)?;
        raw_price.checked_div(factor).ok_or(Error::MathOverflow)
    } else {
        let factor = pow10(ORACLE_DECIMALS - decimals)?;
        raw_price.checked_mul(factor).ok_or(Error::MathOverflow)
    }
}

fn expected_out(amount_in: i128, price7: i128, sell_xlm: bool) -> Result<i128, Error> {
    if amount_in <= 0 || price7 <= 0 {
        return Err(Error::InvalidAmount);
    }
    let one = pow10(ORACLE_DECIMALS)?;
    if sell_xlm {
        amount_in
            .checked_mul(price7)
            .ok_or(Error::MathOverflow)?
            .checked_div(one)
            .ok_or(Error::MathOverflow)
    } else {
        amount_in
            .checked_mul(one)
            .ok_or(Error::MathOverflow)?
            .checked_div(price7)
            .ok_or(Error::MathOverflow)
    }
}
