use crate::errors::Error;
use crate::oracle::{Asset, PriceData};
use crate::types::{
    Kind, Status, TriggerDir, XLM_SAC_TESTNET, DEFAULT_MAX_ORACLE_AGE, DEFAULT_SLIPPAGE_BPS,
    MAX_SLIPPAGE_BPS,
};
use crate::{Vault, VaultClient};

use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, vec, Address, Bytes,
    BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};

// ----------------------------------------------------------------------
// Test mocks: MockToken, MockOracle, MockRouter
// ----------------------------------------------------------------------

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum TokenError {
    InsufficientBalance = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TokenKey {
    Admin,
    Balance(Address),
}

/// Minimal token that enforces `from.require_auth()` on transfer, like a SAC.
/// Registered at the native XLM SAC address in tests.
#[contract]
pub struct MockToken;

#[contractimpl]
impl MockToken {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&TokenKey::Admin, &admin);
    }

    pub fn mint(env: Env, to: Address, amount: i128) {
        let admin: Address = env.storage().instance().get(&TokenKey::Admin).unwrap();
        admin.require_auth();
        let balance = Self::balance(env.clone(), to.clone());
        env.storage()
            .persistent()
            .set(&TokenKey::Balance(to), &(balance + amount));
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&TokenKey::Balance(id))
            .unwrap_or(0)
    }

    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        let from_balance = Self::balance(env.clone(), from.clone());
        if from_balance < amount {
            panic_with_error!(&env, TokenError::InsufficientBalance);
        }
        let to_balance = Self::balance(env.clone(), to.clone());
        env.storage()
            .persistent()
            .set(&TokenKey::Balance(from), &(from_balance - amount));
        env.storage()
            .persistent()
            .set(&TokenKey::Balance(to), &(to_balance + amount));
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OracleKey {
    Price,
    Timestamp,
    Decimals,
}

/// Reflector-like SEP-40 feed: `decimals()` and `lastprice(Asset)`.
#[contract]
pub struct MockOracle;

#[contractimpl]
impl MockOracle {
    pub fn __constructor(env: Env, price: i128, timestamp: u64, decimals: u32) {
        env.storage().instance().set(&OracleKey::Price, &price);
        env.storage()
            .instance()
            .set(&OracleKey::Timestamp, &timestamp);
        env.storage()
            .instance()
            .set(&OracleKey::Decimals, &decimals);
    }

    pub fn set_price(env: Env, price: i128, timestamp: u64) {
        env.storage().instance().set(&OracleKey::Price, &price);
        env.storage()
            .instance()
            .set(&OracleKey::Timestamp, &timestamp);
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&OracleKey::Decimals).unwrap()
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        if asset == Asset::Other(Symbol::new(&env, "XLM")) {
            Some(PriceData {
                price: env.storage().instance().get(&OracleKey::Price).unwrap(),
                timestamp: env
                    .storage()
                    .instance()
                    .get(&OracleKey::Timestamp)
                    .unwrap(),
            })
        } else {
            None
        }
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RouterKey {
    Payout,
    SwapCount,
    LastSwap,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MockSwap {
    pub user: Address,
    pub token_in: Address,
    pub token_out: Address,
    pub amount_in: i128,
    pub out_min: i128,
    pub payout: i128,
}

/// Mirrors Aquarius `swap_chained`: pulls `token_in` from `user` and pays
/// `token_out` back to `user`. It does not check `out_min`, so tests can
/// simulate a router that returns less than `min_out`.
#[contract]
pub struct MockRouter;

#[contractimpl]
impl MockRouter {
    pub fn __constructor(env: Env) {
        env.storage().instance().set(&RouterKey::Payout, &0i128);
        env.storage().instance().set(&RouterKey::SwapCount, &0u32);
        env.storage().instance().remove(&RouterKey::LastSwap);
    }

    pub fn set_payout(env: Env, payout: i128) {
        env.storage().instance().set(&RouterKey::Payout, &payout);
    }

    pub fn swap_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&RouterKey::SwapCount)
            .unwrap_or(0)
    }

    pub fn last_swap(env: Env) -> Option<MockSwap> {
        env.storage().instance().get(&RouterKey::LastSwap)
    }


    pub fn swap_chained(
        env: Env,
        user: Address,
        swaps_chain: Vec<(Vec<Address>, BytesN<32>, Address)>,
        token_in: Address,
        in_amount: u128,
        out_min: u128,
    ) -> u128 {
        let me = env.current_contract_address();
        let last_hop = swaps_chain.last().expect("empty swap chain");
        let token_out = last_hop.2.clone();
        let payout: i128 = env
            .storage()
            .instance()
            .get(&RouterKey::Payout)
            .unwrap_or(0);

        // 1. Pull token_in from user (the vault) to the router.
        TokenClient::new(&env, &token_in).transfer(&user, &me, &(in_amount as i128));

        // 2. Pay token_out from the router to user.
        TokenClient::new(&env, &token_out).transfer(&me, &user, &payout);

        let count: u32 = env
            .storage()
            .instance()
            .get(&RouterKey::SwapCount)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&RouterKey::SwapCount, &(count + 1));
        env.storage().instance().set(
            &RouterKey::LastSwap,
            &MockSwap {
                user,
                token_in,
                token_out,
                amount_in: in_amount as i128,
                out_min: out_min as i128,
                payout,
            },
        );
        payout as u128
    }
}

// ----------------------------------------------------------------------
// Test constants and helpers
// ----------------------------------------------------------------------

const XLM: i128 = 10_000_000; // 1 XLM in raw units (7 decimals)
const NOW: u64 = 1_800_000_000;
const ORACLE_DECIMALS_FEED: u32 = 14;
/// 0.10 USD per XLM with 14 decimals.
const XLM_PRICE_RAW: i128 = 10_000_000_000_000;
/// The same price normalized to 7 decimals: 0.1000000.
const PRICE7: i128 = 1_000_000;

struct Fixture {
    env: Env,
    owner: Address,
    admin: Address,
    vault_id: Address,
    xlm: Address,
    quote: Address,
    router_id: Address,
    oracle_id: Address,
    fee_to: Address,
}

fn mint_mock(env: &Env, admin: &Address, token: &Address, to: &Address, amount: i128) {
    let args: Vec<Val> = (to.clone(), amount).into_val(env);
    env.mock_auths(&[MockAuth {
        address: admin,
        invoke: &MockAuthInvoke {
            contract: token,
            fn_name: "mint",
            args,
            sub_invokes: &[],
        },
    }]);
    MockTokenClient::new(env, token).mint(to, &amount);
}

fn mint_sac(env: &Env, admin: &Address, token: &Address, to: &Address, amount: i128) {
    let args: Vec<Val> = (to.clone(), amount).into_val(env);
    env.mock_auths(&[MockAuth {
        address: admin,
        invoke: &MockAuthInvoke {
            contract: token,
            fn_name: "mint",
            args,
            sub_invokes: &[],
        },
    }]);
    StellarAssetClient::new(env, token).mint(to, &amount);
}

fn setup() -> Fixture {
    setup_with_fee(0)
}

fn setup_with_fee(keeper_fee_bps: u32) -> Fixture {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let owner = Address::generate(&env);
    let admin = Address::generate(&env);
    let fee_to = Address::generate(&env);

    // XLM: MockToken registered at the native testnet XLM SAC address.
    let xlm = Address::from_str(&env, XLM_SAC_TESTNET);
    env.register_at(&xlm, MockToken, (&admin,));

    // Quote asset: a real Stellar Asset Contract (7 decimals).
    let quote = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();

    let router_id = env.register(MockRouter, ());
    let oracle_id = env.register(MockOracle, (XLM_PRICE_RAW, NOW, ORACLE_DECIMALS_FEED));
    let vault_id = env.register(
        Vault,
        (
            &owner,
            &quote,
            &router_id,
            &oracle_id,
            &MAX_SLIPPAGE_BPS,
            &DEFAULT_MAX_ORACLE_AGE,
            &keeper_fee_bps,
        ),
    );

    // Vault holds 100 XLM + 500 TUSDC. Router holds inventory to pay out.
    mint_mock(&env, &admin, &xlm, &vault_id, 100 * XLM);
    mint_mock(&env, &admin, &xlm, &router_id, 100 * XLM);
    mint_sac(&env, &admin, &quote, &vault_id, 5_000_000_000);
    mint_sac(&env, &admin, &quote, &router_id, 5_000_000_000);

    Fixture {
        env,
        owner,
        admin,
        vault_id,
        xlm,
        quote,
        router_id,
        oracle_id,
        fee_to,
    }
}

fn expect_owner_call(
    env: &Env,
    owner: &Address,
    vault_id: &Address,
    fn_name: &str,
    args: Vec<Val>,
) {
    env.mock_auths(&[MockAuth {
        address: owner,
        invoke: &MockAuthInvoke {
            contract: vault_id,
            fn_name,
            args,
            sub_invokes: &[],
        },
    }]);
}

#[allow(clippy::too_many_arguments)]
fn create_dca(
    f: &Fixture,
    token_in: &Address,
    token_out: &Address,
    amount_per_run: i128,
    total_budget: i128,
    interval_secs: u64,
    max_slippage_bps: u32,
) -> u64 {
    let args: Vec<Val> = (
        token_in.clone(),
        token_out.clone(),
        amount_per_run,
        total_budget,
        interval_secs,
        max_slippage_bps,
    )
        .into_val(&f.env);
    expect_owner_call(&f.env, &f.owner, &f.vault_id, "create_dca", args);
    VaultClient::new(&f.env, &f.vault_id).create_dca(
        token_in,
        token_out,
        &amount_per_run,
        &total_budget,
        &interval_secs,
        &max_slippage_bps,
    )
}

#[allow(clippy::too_many_arguments)]
fn create_trigger(
    f: &Fixture,
    token_in: &Address,
    token_out: &Address,
    amount_in: i128,
    trigger_price: i128,
    direction: TriggerDir,
    expires_at: u64,
    max_slippage_bps: u32,
) -> u64 {
    let args: Vec<Val> = (
        token_in.clone(),
        token_out.clone(),
        amount_in,
        trigger_price,
        direction,
        expires_at,
        max_slippage_bps,
    )
        .into_val(&f.env);
    expect_owner_call(&f.env, &f.owner, &f.vault_id, "create_trigger", args);
    VaultClient::new(&f.env, &f.vault_id).create_trigger(
        token_in,
        token_out,
        &amount_in,
        &trigger_price,
        &direction,
        &expires_at,
        &max_slippage_bps,
    )
}

/// Build the one-hop Aquarius swap chain as XDR `Bytes`.
fn chain_xdr(env: &Env, token_in: &Address, token_out: &Address) -> Bytes {
    let hop: (Vec<Address>, BytesN<32>, Address) = (
        vec![env, token_in.clone(), token_out.clone()],
        BytesN::from_array(env, &[7u8; 32]),
        token_out.clone(),
    );
    let chain: Vec<(Vec<Address>, BytesN<32>, Address)> = vec![env, hop];
    chain.to_xdr(env)
}

// ----------------------------------------------------------------------
// Execute path tests
// ----------------------------------------------------------------------

/// A DCA run succeeds, the router pulls `token_in` from the vault using the
/// vault's contract authorization, and the vault receives `token_out`.
#[test]
fn execute_dca_pulls_token_in_and_pays_vault() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    // Sell 10 XLM per run, budget 30 XLM, every 60 s, 100 bps slippage.
    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    let order = vault.get_order(&order_id);
    assert_eq!(order.kind, Kind::Dca);
    assert_eq!(order.next_run_at, NOW + 60);
    assert_eq!(order.remaining_in, 30 * XLM);

    // 10 XLM at 0.10 = 1 TUSDC = 10_000_000 raw.
    // Oracle floor at 100 bps = 9_900_000 raw. Router pays 9_950_000.
    let payout: i128 = 9_950_000;
    router.set_payout(&payout);

    f.env.ledger().set_timestamp(NOW + 60);
    let min_out: i128 = 9_900_000;
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    let xlm = TokenClient::new(&f.env, &f.xlm);
    let quote = TokenClient::new(&f.env, &f.quote);
    let vault_xlm_before = xlm.balance(&f.vault_id);
    let router_xlm_before = xlm.balance(&f.router_id);
    let vault_quote_before = quote.balance(&f.vault_id);

    f.env.mock_auths(&[]);
    let received = vault.execute(&f.fee_to, &order_id, &min_out, &chain);

    // Balance of token_out increased by exactly what the router paid.
    assert_eq!(received, payout);
    assert_eq!(quote.balance(&f.vault_id), vault_quote_before + payout);

    // The router pulled token_in from the vault (vault contract auth worked).
    assert_eq!(xlm.balance(&f.vault_id), vault_xlm_before - 10 * XLM);
    assert_eq!(xlm.balance(&f.router_id), router_xlm_before + 10 * XLM);

    // The router received the vault as user and the order's amount and min_out.
    let last = router.last_swap().unwrap();
    assert_eq!(last.user, f.vault_id);
    assert_eq!(last.token_in, f.xlm);
    assert_eq!(last.token_out, f.quote);
    assert_eq!(last.amount_in, 10 * XLM);
    assert_eq!(last.out_min, min_out);
    assert_eq!(last.payout, payout);
    assert_eq!(router.swap_count(), 1);

    // Order state advanced.
    let order = vault.get_order(&order_id);
    assert_eq!(order.remaining_in, 20 * XLM);
    assert_eq!(order.next_run_at, NOW + 120);
    assert_eq!(order.status, Status::Active);
}

/// The token really requires the vault's authorization: a direct router call
/// that tries to pull from the vault fails, and no tokens move.
#[test]
fn router_token_pull_fails_without_vault_authorization() {
    let f = setup();
    let router = MockRouterClient::new(&f.env, &f.router_id);
    router.set_payout(&9_950_000);

    let hop: (Vec<Address>, BytesN<32>, Address) = (
        vec![&f.env, f.xlm.clone(), f.quote.clone()],
        BytesN::from_array(&f.env, &[7u8; 32]),
        f.quote.clone(),
    );
    let chain: Vec<(Vec<Address>, BytesN<32>, Address)> = vec![&f.env, hop];

    f.env.mock_auths(&[]);
    let result = router.try_swap_chained(
        &f.vault_id,
        &chain,
        &f.xlm,
        &((10 * XLM) as u128),
        &(9_900_000u128),
    );
    assert!(result.is_err());

    // Nothing moved.
    let xlm = TokenClient::new(&f.env, &f.xlm);
    assert_eq!(xlm.balance(&f.vault_id), 100 * XLM);
    assert_eq!(xlm.balance(&f.router_id), 100 * XLM);
    assert_eq!(router.swap_count(), 0);
}

/// Balance-delta guard: the router pulls `token_in` and pays less than
/// `min_out` (even though the router itself does not revert). The vault
/// reverts with `RouterResultBelowMin` and leaves all state unchanged.
#[test]
fn execute_reverts_and_keeps_state_when_router_pays_below_min_out() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    // Router pays 0.90 TUSDC, but min_out is 0.99 TUSDC.
    router.set_payout(&9_000_000);

    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    let xlm = TokenClient::new(&f.env, &f.xlm);
    let quote = TokenClient::new(&f.env, &f.quote);
    let vault_xlm_before = xlm.balance(&f.vault_id);
    let vault_quote_before = quote.balance(&f.vault_id);
    let router_xlm_before = xlm.balance(&f.router_id);
    let router_quote_before = quote.balance(&f.router_id);
    let order_before = vault.get_order(&order_id);

    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::RouterResultBelowMin)));

    // Whole transaction reverted: balances, order and router state are unchanged.
    assert_eq!(xlm.balance(&f.vault_id), vault_xlm_before);
    assert_eq!(quote.balance(&f.vault_id), vault_quote_before);
    assert_eq!(xlm.balance(&f.router_id), router_xlm_before);
    assert_eq!(quote.balance(&f.router_id), router_quote_before);
    assert_eq!(vault.get_order(&order_id), order_before);
    assert_eq!(router.swap_count(), 0);
    assert_eq!(router.last_swap(), None);
}

/// `min_out` below the oracle floor is rejected before the router is called.
#[test]
fn execute_rejects_min_out_below_oracle_floor() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&9_950_000);
    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    let order_before = vault.get_order(&order_id);
    f.env.mock_auths(&[]);
    // Oracle floor is 9_900_000. One raw unit below fails.
    let result = vault.try_execute(&f.fee_to, &order_id, &9_899_999, &chain);
    assert_eq!(result, Err(Ok(Error::SlippageTooHigh)));

    assert_eq!(TokenClient::new(&f.env, &f.xlm).balance(&f.vault_id), 100 * XLM);
    assert_eq!(vault.get_order(&order_id), order_before);
    assert_eq!(router.swap_count(), 0);
}

/// Buy side: TUSDC in, XLM out. Uses the inverted floor math, pulls TUSDC
/// from the vault and measures the XLM balance delta.
#[test]
fn execute_buy_side_uses_inverted_floor_and_measures_xlm_delta() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    // Spend 1 TUSDC per run (10_000_000 raw), budget 3 TUSDC.
    let order_id = create_dca(
        &f,
        &f.quote,
        &f.xlm,
        10_000_000,
        30_000_000,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    // 1 TUSDC at 0.10 = 10 XLM = 100_000_000 raw. Floor at 100 bps = 99_000_000.
    router.set_payout(&99_500_000);
    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.quote, &f.xlm);

    let xlm = TokenClient::new(&f.env, &f.xlm);
    let quote = TokenClient::new(&f.env, &f.quote);
    let vault_xlm_before = xlm.balance(&f.vault_id);
    let vault_quote_before = quote.balance(&f.vault_id);

    f.env.mock_auths(&[]);
    // Below floor: rejected.
    let result = vault.try_execute(&f.fee_to, &order_id, &98_999_999, &chain);
    assert_eq!(result, Err(Ok(Error::SlippageTooHigh)));

    // At floor: accepted.
    let received = vault.execute(&f.fee_to, &order_id, &99_000_000, &chain);
    assert_eq!(received, 99_500_000);
    assert_eq!(quote.balance(&f.vault_id), vault_quote_before - 10_000_000);
    assert_eq!(xlm.balance(&f.vault_id), vault_xlm_before + 99_500_000);

    let order = vault.get_order(&order_id);
    assert_eq!(order.remaining_in, 20_000_000);
    assert_eq!(order.status, Status::Active);
}

/// After one DCA run, `next_run_at` advances and a second run inside the
/// interval fails with `NotDue`. The `order_executed` event is published.
#[test]
fn execute_dca_emits_event_and_blocks_second_run_in_interval() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&9_950_000);
    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    f.env.mock_auths(&[]);
    let received = vault.execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(received, 9_950_000);

    // The last vault event is order_executed with order_id as the first topic.
    let events = f.env.events().all().filter_by_contract(&f.vault_id);
    let list = events.events();
    let last = list.last().expect("expected an event");
    let body = match &last.body {
        soroban_sdk::xdr::ContractEventBody::V0(v0) => v0,
    };
    let topic_name: Symbol = Symbol::try_from_val(&f.env, &body.topics[0]).unwrap();
    let topic_order_id = match &body.topics[1] {
        soroban_sdk::xdr::ScVal::U64(id) => *id,
        _ => panic!("expected a u64 order id topic"),
    };
    assert_eq!(topic_name, Symbol::new(&f.env, "order_executed"));
    assert_eq!(topic_order_id, order_id);

    // Same timestamp: next_run_at is NOW + 120, so a second run fails.
    let xlm = TokenClient::new(&f.env, &f.xlm);
    let quote = TokenClient::new(&f.env, &f.quote);
    let xlm_before = xlm.balance(&f.vault_id);
    let quote_before = quote.balance(&f.vault_id);
    let order_before = vault.get_order(&order_id);

    let second = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(second, Err(Ok(Error::NotDue)));
    assert_eq!(xlm.balance(&f.vault_id), xlm_before);
    assert_eq!(quote.balance(&f.vault_id), quote_before);
    assert_eq!(vault.get_order(&order_id), order_before);
    assert_eq!(router.swap_count(), 1);
}

#[test]
fn execute_rejects_dca_before_next_run_at() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&9_950_000);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    // Now == created_at, first run is one interval later.
    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::NotDue)));
    assert_eq!(TokenClient::new(&f.env, &f.xlm).balance(&f.vault_id), 100 * XLM);
    assert_eq!(router.swap_count(), 0);
}

#[test]
fn execute_trigger_above_fires_once_and_completes() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    // Trigger when price >= 0.10; current oracle price is exactly 0.10.
    let order_id = create_trigger(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        PRICE7,
        TriggerDir::Above,
        0,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&9_950_000);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    f.env.mock_auths(&[]);
    let received = vault.execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(received, 9_950_000);

    let order = vault.get_order(&order_id);
    assert_eq!(order.status, Status::Completed);

    // One-shot: a second execute fails.
    let second = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(second, Err(Ok(Error::OrderNotActive)));
    assert_eq!(router.swap_count(), 1);
}

#[test]
fn execute_trigger_below_waits_for_price_drop_then_fires() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);
    let oracle = MockOracleClient::new(&f.env, &f.oracle_id);

    // Stop-loss: trigger when price <= 0.09.
    let order_id = create_trigger(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        900_000,
        TriggerDir::Below,
        0,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&8_000_000);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    f.env.mock_auths(&[]);
    // Price is 0.10, so the below trigger is not met.
    let result = vault.try_execute(&f.fee_to, &order_id, &7_000_000, &chain);
    assert_eq!(result, Err(Ok(Error::TriggerNotMet)));
    assert_eq!(router.swap_count(), 0);

    // Price drops to 0.08 (raw with 14 decimals = 8_000_000_000_000).
    oracle.set_price(&8_000_000_000_000, &NOW);
    // Expected 0.8 TUSDC = 8_000_000; floor at 100 bps = 7_920_000.
    let received = vault.execute(&f.fee_to, &order_id, &7_920_000, &chain);
    assert_eq!(received, 8_000_000);
    assert_eq!(vault.get_order(&order_id).status, Status::Completed);
}

#[test]
fn execute_rejects_stale_oracle_and_expired_trigger() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);
    let oracle = MockOracleClient::new(&f.env, &f.oracle_id);

    let dca_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&9_950_000);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    // Oracle updated_at = NOW, max age = 300 s. At NOW + 361 it is stale.
    f.env.ledger().set_timestamp(NOW + 361);
    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &dca_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::StaleOracle)));

    // Future timestamp beyond the 60 s tolerance is also stale.
    // Order is due at NOW + 60; oracle claims NOW + 121 (61 s ahead).
    f.env.ledger().set_timestamp(NOW + 60);
    oracle.set_price(&XLM_PRICE_RAW, &(NOW + 121));
    let result = vault.try_execute(&f.fee_to, &dca_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::StaleOracle)));
    assert_eq!(router.swap_count(), 0);

    // Expired trigger fails before any oracle check.
    f.env.ledger().set_timestamp(NOW);
    oracle.set_price(&XLM_PRICE_RAW, &NOW);
    let trigger_id = create_trigger(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        PRICE7,
        TriggerDir::Above,
        NOW + 100,
        DEFAULT_SLIPPAGE_BPS,
    );
    f.env.ledger().set_timestamp(NOW + 101);
    oracle.set_price(&XLM_PRICE_RAW, &(NOW + 101));
    let result = vault.try_execute(&f.fee_to, &trigger_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::Expired)));
}

#[test]
fn execute_rejects_insufficient_balance() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    // Vault holds 100 XLM; this trigger wants 200 XLM.
    let order_id = create_trigger(
        &f,
        &f.xlm,
        &f.quote,
        200 * XLM,
        PRICE7,
        TriggerDir::Above,
        0,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&199_000_000);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &order_id, &198_000_000, &chain);
    assert_eq!(result, Err(Ok(Error::InsufficientBalance)));
    assert_eq!(router.swap_count(), 0);
    assert_eq!(vault.get_order(&order_id).status, Status::Active);
}

#[test]
fn execute_rejects_when_paused_and_after_cancel() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&9_950_000);
    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    // Pause blocks execute.
    expect_owner_call(
        &f.env,
        &f.owner,
        &f.vault_id,
        "set_paused",
        (true,).into_val(&f.env),
    );
    vault.set_paused(&true);
    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::Paused)));

    // Resume brings it back.
    expect_owner_call(
        &f.env,
        &f.owner,
        &f.vault_id,
        "set_paused",
        (false,).into_val(&f.env),
    );
    vault.set_paused(&false);

    // Cancel blocks execute.
    expect_owner_call(
        &f.env,
        &f.owner,
        &f.vault_id,
        "cancel_order",
        (order_id,).into_val(&f.env),
    );
    vault.cancel_order(&order_id);
    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::OrderNotActive)));
    assert_eq!(router.swap_count(), 0);
}

/// The swap chain must start with the order input token, link hop by hop, end
/// with the order output token and stay short.
#[test]
fn execute_rejects_bad_swap_chains() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    router.set_payout(&9_950_000);
    f.env.ledger().set_timestamp(NOW + 60);
    f.env.mock_auths(&[]);

    // Wrong first token: the chain starts with quote although the order sells XLM.
    let hop1: (Vec<Address>, BytesN<32>, Address) = (
        vec![&f.env, f.quote.clone(), f.xlm.clone()],
        BytesN::from_array(&f.env, &[1u8; 32]),
        f.xlm.clone(),
    );
    let hop2: (Vec<Address>, BytesN<32>, Address) = (
        vec![&f.env, f.xlm.clone(), f.quote.clone()],
        BytesN::from_array(&f.env, &[2u8; 32]),
        f.quote.clone(),
    );
    let wrong_first: Vec<(Vec<Address>, BytesN<32>, Address)> = vec![&f.env, hop1, hop2];
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &wrong_first.to_xdr(&f.env));
    assert_eq!(result, Err(Ok(Error::InvalidSwapChain)));

    // Wrong final token.
    let wrong_last = chain_xdr(&f.env, &f.quote, &f.xlm);
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &wrong_last);
    assert_eq!(result, Err(Ok(Error::InvalidSwapChain)));

    // More than MAX_SWAP_HOPS hops, even when the chain links correctly.
    let mut hops: Vec<(Vec<Address>, BytesN<32>, Address)> = Vec::new(&f.env);
    for i in 0..5u8 {
        let (tin, tout) = if i % 2 == 0 {
            (f.xlm.clone(), f.quote.clone())
        } else {
            (f.quote.clone(), f.xlm.clone())
        };
        hops.push_back((
            vec![&f.env, tin, tout.clone()],
            BytesN::from_array(&f.env, &[i; 32]),
            tout,
        ));
    }
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &hops.to_xdr(&f.env));
    assert_eq!(result, Err(Ok(Error::InvalidSwapChain)));

    // A hop whose pool does not contain both the input and the output token.
    let bad_hop: (Vec<Address>, BytesN<32>, Address) = (
        vec![&f.env, f.xlm.clone(), f.xlm.clone()],
        BytesN::from_array(&f.env, &[9u8; 32]),
        f.quote.clone(),
    );
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &vec![&f.env, bad_hop].to_xdr(&f.env));
    assert_eq!(result, Err(Ok(Error::InvalidSwapChain)));

    assert_eq!(router.swap_count(), 0);
    assert_eq!(vault.get_order(&order_id).status, Status::Active);
}

/// Lowering the vault cap with set_max_slippage also limits orders that were
/// created earlier with a higher per-order slippage.
#[test]
fn execute_uses_lower_vault_slippage_cap_for_existing_orders() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    // Order allows the hard cap 200 bps.
    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        MAX_SLIPPAGE_BPS,
    );
    // Owner lowers the vault cap to 50 bps.
    expect_owner_call(
        &f.env,
        &f.owner,
        &f.vault_id,
        "set_max_slippage",
        (50u32,).into_val(&f.env),
    );
    vault.set_max_slippage(&50);

    // Expected 1.0 TUSDC. The 50 bps floor is 9_950_000; the 200 bps floor was
    // 9_800_000. The router pays 9_920_000: enough for the old order value,
    // not enough for the new vault cap.
    router.set_payout(&9_920_000);
    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &order_id, &9_920_000, &chain);
    assert_eq!(result, Err(Ok(Error::SlippageTooHigh)));
    assert_eq!(router.swap_count(), 0);
}

/// The keeper bounty is a fixed share of the swap output, paid to `fee_to`.
/// The owner receives the rest, and that net amount is the return value.
#[test]
fn execute_pays_keeper_fee_from_swap_output_to_fee_to() {
    let f = setup_with_fee(25);
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    // 10 XLM at 0.10 = 10_000_000 raw TUSDC. 25 bps fee = 25_000, net = 9_975_000.
    router.set_payout(&10_000_000);
    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    let quote = TokenClient::new(&f.env, &f.quote);
    let vault_before = quote.balance(&f.vault_id);
    let keeper_before = quote.balance(&f.fee_to);

    f.env.mock_auths(&[]);
    let net = vault.execute(&f.fee_to, &order_id, &9_900_000, &chain);

    assert_eq!(net, 9_975_000);
    assert_eq!(quote.balance(&f.vault_id), vault_before + 9_975_000);
    assert_eq!(quote.balance(&f.fee_to), keeper_before + 25_000);
    assert_eq!(router.swap_count(), 1);
}

/// If the fee would leave the owner below the oracle floor, the whole run reverts.
#[test]
fn execute_rejects_when_fee_would_push_net_below_floor() {
    let f = setup_with_fee(100); // 1% fee, the cap
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);

    let order_id = create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM,
        30 * XLM,
        60,
        DEFAULT_SLIPPAGE_BPS,
    );
    // Floor is 9_900_000. The router pays 9_950_000, so `received >= min_out`
    // passes, but the 1% fee (99_500) leaves 9_850_500, below the floor.
    router.set_payout(&9_950_000);
    f.env.ledger().set_timestamp(NOW + 60);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    let quote = TokenClient::new(&f.env, &f.quote);
    let keeper_before = quote.balance(&f.fee_to);

    f.env.mock_auths(&[]);
    let result = vault.try_execute(&f.fee_to, &order_id, &9_900_000, &chain);
    assert_eq!(result, Err(Ok(Error::SlippageTooHigh)));
    assert_eq!(router.swap_count(), 0);
    assert_eq!(quote.balance(&f.fee_to), keeper_before);
    assert_eq!(vault.get_order(&order_id).status, Status::Active);
}

// ----------------------------------------------------------------------
// Setup and validation tests
// ----------------------------------------------------------------------

#[test]
fn constructor_stores_config_and_next_order_id() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let config = vault.get_config();
    assert_eq!(config.owner, f.owner);
    assert_eq!(config.xlm, f.xlm);
    assert_eq!(config.quote_asset, f.quote);
    assert_eq!(config.router, f.router_id);
    assert_eq!(config.oracle, f.oracle_id);
    assert_eq!(config.max_slippage_bps, MAX_SLIPPAGE_BPS);
    assert_eq!(config.max_oracle_age_secs, DEFAULT_MAX_ORACLE_AGE);
    assert_eq!(config.keeper_fee_bps, 0);
    assert!(!config.paused);
    assert_eq!(vault.next_order_id(), 1);
    assert_eq!(vault.list_orders().len(), 0);
}

#[test]
fn create_order_validation() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let other = Address::generate(&f.env);

    // Validation runs after the owner auth check; mock the owner auth here.
    let vault = vault.mock_all_auths();

    // Unsupported asset pair.
    let result = vault.try_create_dca(&f.xlm, &other, &(10 * XLM), &(10 * XLM), &60, &100);
    assert_eq!(result, Err(Ok(Error::UnsupportedAsset)));
    let result = vault.try_create_dca(&f.xlm, &f.xlm, &(10 * XLM), &(10 * XLM), &60, &100);
    assert_eq!(result, Err(Ok(Error::UnsupportedAsset)));

    // Amount below min order amount.
    let result = vault.try_create_dca(&f.xlm, &f.quote, &0, &(10 * XLM), &60, &100);
    assert_eq!(result, Err(Ok(Error::InvalidAmount)));
    let result = vault.try_create_dca(&f.xlm, &f.quote, &1_000, &(10 * XLM), &60, &100);
    assert_eq!(result, Err(Ok(Error::InvalidAmount)));

    // Budget below amount per run.
    let result = vault.try_create_dca(&f.xlm, &f.quote, &(10 * XLM), &(5 * XLM), &60, &100);
    assert_eq!(result, Err(Ok(Error::InvalidAmount)));

    // Interval below 60 s.
    let result = vault.try_create_dca(&f.xlm, &f.quote, &(10 * XLM), &(10 * XLM), &59, &100);
    assert_eq!(result, Err(Ok(Error::InvalidInterval)));

    // Slippage above the vault cap.
    let result = vault.try_create_dca(&f.xlm, &f.quote, &(10 * XLM), &(10 * XLM), &60, &201);
    assert_eq!(result, Err(Ok(Error::InvalidSlippage)));

    // Trigger validation.
    let result = vault.try_create_trigger(
        &f.xlm,
        &f.quote,
        &(10 * XLM),
        &0,
        &TriggerDir::Above,
        &0,
        &100,
    );
    assert_eq!(result, Err(Ok(Error::InvalidAmount)));
    let result = vault.try_create_trigger(
        &f.xlm,
        &f.quote,
        &(10 * XLM),
        &PRICE7,
        &TriggerDir::Above,
        &(NOW - 1),
        &100,
    );
    assert_eq!(result, Err(Ok(Error::Expired)));
}

/// Owner-only functions need the owner's auth. These calls have no auth
/// entries, so they must fail (errors after the `require_auth` check are
/// never reached).
#[test]
fn owner_functions_require_owner_auth() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);

    f.env.mock_auths(&[]);
    assert!(vault
        .try_create_dca(&f.xlm, &f.quote, &(10 * XLM), &(10 * XLM), &60, &100)
        .is_err());
    assert!(vault.try_set_paused(&true).is_err());
    assert!(vault.try_cancel_order(&1).is_err());
    assert!(vault.try_set_max_slippage(&50).is_err());
    assert!(vault.try_withdraw(&f.xlm, &XLM).is_err());
    assert_eq!(vault.get_config().max_slippage_bps, MAX_SLIPPAGE_BPS);
}

#[test]
fn deposit_and_withdraw_move_tokens_for_owner() {
    let f = setup();
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let owner = &f.owner;

    // Owner needs XLM to deposit. Mint to owner.
    mint_mock(&f.env, &f.admin, &f.xlm, owner, 10 * XLM);

    let xlm = TokenClient::new(&f.env, &f.xlm);
    let vault_before = xlm.balance(&f.vault_id);
    let owner_before = xlm.balance(owner);

    vault.mock_all_auths().deposit(&f.xlm, &(10 * XLM));
    assert_eq!(xlm.balance(&f.vault_id), vault_before + 10 * XLM);
    assert_eq!(xlm.balance(owner), owner_before - 10 * XLM);

    vault.mock_all_auths().withdraw(&f.xlm, &(4 * XLM));
    assert_eq!(xlm.balance(&f.vault_id), vault_before + 6 * XLM);
    assert_eq!(xlm.balance(owner), owner_before - 6 * XLM);

    // Withdrawing an unsupported asset fails.
    let other = Address::generate(&f.env);
    let result = vault.mock_all_auths().try_withdraw(&other, &XLM);
    assert_eq!(result, Err(Ok(Error::UnsupportedAsset)));
}

// ----------------------------------------------------------------------
// Invariant and fuzz-style property tests (deterministic PRNG, no extra deps)
// ----------------------------------------------------------------------

struct Lcg(u64);

impl Lcg {
    fn new(seed: u64) -> Self {
        Lcg(seed)
    }

    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.0 >> 11
    }

    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next() % (hi - lo + 1)
    }
}

/// The oracle floor must never exceed the expected output, must fall as
/// slippage rises, and must fail closed on bad inputs.
#[test]
fn fuzz_math_floor_invariants() {
    let mut rng = Lcg::new(0xA11CE);
    for _ in 0..2_000 {
        let amount_in = rng.range(1, 1_000_000_000_000_000) as i128;
        let price7 = rng.range(1, 100_000_000_000_000) as i128;
        let bps = rng.range(0, MAX_SLIPPAGE_BPS as u64) as u32;
        for sell_xlm in [true, false] {
            let expected = crate::math::expected_out(amount_in, price7, sell_xlm).unwrap();
            let floor = crate::math::oracle_floor(amount_in, price7, sell_xlm, bps).unwrap();
            assert!(floor >= 0);
            assert!(floor <= expected);
            assert_eq!(floor, expected * (10_000 - bps as i128) / 10_000);
            assert_eq!(
                crate::math::oracle_floor(amount_in, price7, sell_xlm, 0).unwrap(),
                expected
            );
            let max_floor =
                crate::math::oracle_floor(amount_in, price7, sell_xlm, MAX_SLIPPAGE_BPS).unwrap();
            assert!(max_floor <= floor);
            if bps < MAX_SLIPPAGE_BPS {
                let next = crate::math::oracle_floor(amount_in, price7, sell_xlm, bps + 1).unwrap();
                assert!(next <= floor);
            }
        }
    }
    assert_eq!(
        crate::math::oracle_floor(0, 1_000_000, true, 0),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        crate::math::oracle_floor(10 * XLM, 0, true, 0),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        crate::math::oracle_floor(10 * XLM, 1_000_000, true, 201),
        Err(Error::InvalidSlippage)
    );
    assert_eq!(
        crate::math::apply_slippage_down(1_000, 201),
        Err(Error::InvalidSlippage)
    );
    assert_eq!(
        crate::math::expected_out(i128::MAX, i128::MAX, true),
        Err(Error::MathOverflow)
    );
}

/// Random DCA runs with a 25 bps keeper fee: owner net + keeper fee must equal
/// the swap output, state must stay consistent, and a bad min_out must revert
/// with no balance or order change.
#[test]
fn fuzz_dca_lifecycle_and_fee_invariants() {
    let f = setup_with_fee(25);
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let router = MockRouterClient::new(&f.env, &f.router_id);
    let quote = TokenClient::new(&f.env, &f.quote);
    let xlm = TokenClient::new(&f.env, &f.xlm);
    let mut rng = Lcg::new(0xBEEF);

    let mut created: Vec<u64> = Vec::new(&f.env);
    let mut expected_id = vault.next_order_id();
    for _ in 0..6 {
        let per = XLM * rng.range(1, 3) as i128;
        let runs = rng.range(1, 3) as i128;
        let budget = per * runs;
        let interval = 60 + rng.range(0, 120);
        let slip = rng.range(0, MAX_SLIPPAGE_BPS as u64) as u32;
        let id = create_dca(&f, &f.xlm, &f.quote, per, budget, interval, slip);
        assert_eq!(id, expected_id);
        expected_id += 1;
        let order = vault.get_order(&id);
        assert_eq!(order.id, id);
        assert_eq!(order.kind, Kind::Dca);
        assert_eq!(order.status, Status::Active);
        assert_eq!(order.amount_in, per);
        assert_eq!(order.remaining_in, budget);
        assert_eq!(order.interval_secs, interval);
        assert_eq!(order.next_run_at, NOW + interval);
        assert_eq!(order.max_slippage_bps, slip);
        created.push_back(id);
    }
    assert_eq!(vault.next_order_id(), expected_id);
    assert_eq!(vault.list_orders().len(), created.len());

    // Cancel a random subset; a second cancel must fail and the order stays inactive.
    for idx in 0..created.len() {
        let id = created.get(idx).unwrap();
        if rng.range(0, 2) == 0 {
            vault.mock_all_auths().cancel_order(&id);
            assert_eq!(vault.get_order(&id).status, Status::Cancelled);
            let again = vault.mock_all_auths().try_cancel_order(&id);
            assert_eq!(again, Err(Ok(Error::OrderNotActive)));
        }
    }

    let mut executed = 0u32;
    for idx in 0..created.len() {
        let id = created.get(idx).unwrap();
        let order = vault.get_order(&id);
        if order.status != Status::Active {
            continue;
        }
        let now = f.env.ledger().timestamp();
        if now < order.next_run_at {
            f.env.ledger().set_timestamp(order.next_run_at);
        }
        let now = f.env.ledger().timestamp();
        let price7 = rng.range(500_000, 2_000_000) as i128;
        MockOracleClient::new(&f.env, &f.oracle_id).set_price(&(price7 * 10_000_000), &now);

        let cfg = vault.get_config();
        let slip = if order.max_slippage_bps < cfg.max_slippage_bps {
            order.max_slippage_bps
        } else {
            cfg.max_slippage_bps
        };
        let floor = crate::math::oracle_floor(order.amount_in, price7, true, slip).unwrap();
        assert!(floor > 0);
        // Output covers the 25 bps fee and still leaves at least the oracle floor.
        let payout = floor + floor / 100 + 1;
        let fee = payout * cfg.keeper_fee_bps as i128 / 10_000;
        let net_expected = payout - fee;
        assert!(net_expected >= floor);
        router.set_payout(&payout);

        let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
        let vault_quote_before = quote.balance(&f.vault_id);
        let fee_to_before = quote.balance(&f.fee_to);
        let vault_xlm_before = xlm.balance(&f.vault_id);
        let swaps_before = router.swap_count();

        // min_out below the floor must revert with no balance or order change.
        f.env.mock_auths(&[]);
        let rejected = vault.try_execute(&f.fee_to, &id, &(floor - 1), &chain);
        assert_eq!(rejected, Err(Ok(Error::SlippageTooHigh)));
        assert_eq!(router.swap_count(), swaps_before);
        assert_eq!(quote.balance(&f.vault_id), vault_quote_before);
        assert_eq!(quote.balance(&f.fee_to), fee_to_before);
        assert_eq!(xlm.balance(&f.vault_id), vault_xlm_before);
        assert_eq!(vault.get_order(&id), order);

        f.env.mock_auths(&[]);
        let net = vault.execute(&f.fee_to, &id, &floor, &chain);
        assert_eq!(net, net_expected);
        assert_eq!(net + fee, payout);
        assert_eq!(quote.balance(&f.vault_id), vault_quote_before + net_expected);
        assert_eq!(quote.balance(&f.fee_to), fee_to_before + fee);
        assert_eq!(xlm.balance(&f.vault_id), vault_xlm_before - order.amount_in);
        assert_eq!(router.swap_count(), swaps_before + 1);

        let after = vault.get_order(&id);
        assert_eq!(after.remaining_in, order.remaining_in - order.amount_in);
        assert_eq!(after.next_run_at, order.next_run_at + order.interval_secs);
        if after.remaining_in < after.amount_in {
            assert_eq!(after.status, Status::Completed);
        } else {
            assert_eq!(after.status, Status::Active);
        }
        executed += 1;
    }
    assert!(executed >= 1);

    // Paused vault: execute must fail closed and leave state untouched.
    let pause_id = create_dca(&f, &f.xlm, &f.quote, XLM, 2 * XLM, 60, 100);
    let now = f.env.ledger().timestamp() + 60;
    f.env.ledger().set_timestamp(now);
    MockOracleClient::new(&f.env, &f.oracle_id).set_price(&(1_000_000 * 10_000_000), &now);
    vault.mock_all_auths().set_paused(&true);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let quote_before = quote.balance(&f.vault_id);
    let xlm_before = xlm.balance(&f.vault_id);
    f.env.mock_auths(&[]);
    let paused_res = vault.try_execute(&f.fee_to, &pause_id, &1_000_000, &chain);
    assert_eq!(paused_res, Err(Ok(Error::Paused)));
    assert_eq!(quote.balance(&f.vault_id), quote_before);
    assert_eq!(xlm.balance(&f.vault_id), xlm_before);
    assert_eq!(vault.get_order(&pause_id).status, Status::Active);
}

/// Random invalid inputs must always fail closed and never consume an order id.
#[test]
fn fuzz_validation_rejects_bad_inputs_without_state_change() {
    let f = setup_with_fee(25);
    let vault = VaultClient::new(&f.env, &f.vault_id);
    let all = VaultClient::new(&f.env, &f.vault_id).mock_all_auths();
    let mut rng = Lcg::new(0xBAD5EED);
    let other = Address::generate(&f.env);
    let start_next = vault.next_order_id();
    for _ in 0..50 {
        let bad_slip = rng.range(201, 5_000) as u32;
        let res = all.try_create_dca(&f.xlm, &f.quote, &XLM, &XLM, &60, &bad_slip);
        assert_eq!(res, Err(Ok(Error::InvalidSlippage)));
        let bad_interval = rng.range(0, 59);
        let res = all.try_create_dca(&f.xlm, &f.quote, &XLM, &XLM, &bad_interval, &100);
        assert_eq!(res, Err(Ok(Error::InvalidInterval)));
        let tiny = rng.range(0, 9_999_999) as i128;
        let res = all.try_create_dca(&f.xlm, &f.quote, &tiny, &XLM, &60, &100);
        assert_eq!(res, Err(Ok(Error::InvalidAmount)));
        let res = all.try_create_dca(&f.xlm, &f.quote, &(10 * XLM), &(5 * XLM), &60, &100);
        assert_eq!(res, Err(Ok(Error::InvalidAmount)));
        let res = all.try_create_dca(&other, &f.quote, &XLM, &XLM, &60, &100);
        assert_eq!(res, Err(Ok(Error::UnsupportedAsset)));
        let res = all.try_create_trigger(
            &f.xlm,
            &f.quote,
            &XLM,
            &0,
            &TriggerDir::Above,
            &0,
            &100,
        );
        assert_eq!(res, Err(Ok(Error::InvalidAmount)));
        let now = f.env.ledger().timestamp();
        let res = all.try_create_trigger(
            &f.xlm,
            &f.quote,
            &XLM,
            &(10 * XLM),
            &TriggerDir::Below,
            &now,
            &100,
        );
        assert_eq!(res, Err(Ok(Error::Expired)));
    }
    assert_eq!(vault.next_order_id(), start_next);
    assert_eq!(vault.list_orders().len(), 0);
    assert_eq!(vault.get_config().max_slippage_bps, MAX_SLIPPAGE_BPS);
}
