use crate::{
    Asset, DcaRule, Error, PolicyConfig, PriceData, RuleStatus, SmartAccountDcaPolicy,
    SmartAccountDcaPolicyClient, TESTNET_USDC_SAC, TESTNET_XLM_SAC,
};

use soroban_sdk::testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, vec, Address, Bytes,
    BytesN, Env, IntoVal, Symbol, Val, Vec,
};

// ----------------------------------------------------------------------
// Test mocks: token and SEP-40 oracle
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

/// Minimal token used at the pinned testnet XLM and USDC SAC addresses.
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

    #[allow(dead_code)]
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

// ----------------------------------------------------------------------
// Constants, fixture and helpers
// ----------------------------------------------------------------------

const XLM_UNIT: i128 = 10_000_000;
const NOW: u64 = 1_800_000_000;
const PRICE7: i128 = 1_000_000; // 0.10 USD per XLM
const FEED_DECIMALS: u32 = 14;
const XLM_PRICE_RAW: i128 = 10_000_000_000_000; // 0.10 with 14 decimals

struct Fixture {
    env: Env,
    account: Address,
    policy_id: Address,
    xlm: Address,
    quote: Address,
    router: Address,
    oracle: Address,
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

fn setup_with(max_slippage_bps: u32, max_oracle_age_secs: u64) -> Fixture {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let account = Address::generate(&env);
    let admin = Address::generate(&env);
    let router = Address::generate(&env);

    let xlm = Address::from_str(&env, TESTNET_XLM_SAC);
    env.register_at(&xlm, MockToken, (&admin,));
    let quote = Address::from_str(&env, TESTNET_USDC_SAC);
    env.register_at(&quote, MockToken, (&admin,));

    let oracle = env.register(MockOracle, (XLM_PRICE_RAW, NOW, FEED_DECIMALS));
    let policy_id = env.register(
        SmartAccountDcaPolicy,
        (
            &account,
            &quote,
            &router,
            &oracle,
            &max_slippage_bps,
            &max_oracle_age_secs,
        ),
    );

    mint_mock(&env, &admin, &xlm, &account, 100 * XLM_UNIT);
    mint_mock(&env, &admin, &quote, &account, 5_000_000_000);

    Fixture {
        env,
        account,
        policy_id,
        xlm,
        quote,
        router,
        oracle,
    }
}

fn setup() -> Fixture {
    setup_with(200, 300)
}

fn expect_account_call(
    env: &Env,
    account: &Address,
    policy_id: &Address,
    fn_name: &str,
    args: Vec<Val>,
) {
    env.mock_auths(&[MockAuth {
        address: account,
        invoke: &MockAuthInvoke {
            contract: policy_id,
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
    expires_at: u64,
) {
    let args: Vec<Val> = (
        token_in.clone(),
        token_out.clone(),
        amount_per_run,
        total_budget,
        interval_secs,
        max_slippage_bps,
        expires_at,
    )
        .into_val(&f.env);
    expect_account_call(&f.env, &f.account, &f.policy_id, "create_dca", args);
    SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id).create_dca(
        token_in,
        token_out,
        &amount_per_run,
        &total_budget,
        &interval_secs,
        &max_slippage_bps,
        &expires_at,
    );
}

fn cancel_rule(f: &Fixture) {
    let args = Vec::<Val>::new(&f.env);
    expect_account_call(&f.env, &f.account, &f.policy_id, "cancel_rule", args);
    SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id).cancel_rule();
}

fn set_paused(f: &Fixture, paused: bool) {
    let args: Vec<Val> = (paused,).into_val(&f.env);
    expect_account_call(&f.env, &f.account, &f.policy_id, "set_paused", args);
    SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id).set_paused(&paused);
}

fn chain_xdr(env: &Env, token_in: &Address, token_out: &Address) -> Bytes {
    let hop: (Vec<Address>, BytesN<32>, Address) = (
        vec![env, token_in.clone(), token_out.clone()],
        BytesN::from_array(env, &[7u8; 32]),
        token_out.clone(),
    );
    let chain: Vec<(Vec<Address>, BytesN<32>, Address)> = vec![env, hop];
    chain.to_xdr(env)
}

fn enforce(
    f: &Fixture,
    user: &Address,
    target: &Address,
    fn_name: &str,
    chain: &Bytes,
    in_amount: i128,
    min_out: i128,
) -> Result<(), Error> {
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let result = client.try_enforce(
        user,
        target,
        &Symbol::new(&f.env, fn_name),
        chain,
        &in_amount,
        &min_out,
    );
    match result {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => panic!("result decode failed"),
        Err(Ok(err)) => Err(err),
        Err(Err(_)) => panic!("contract call trapped"),
    }
}

fn enforce_ok(f: &Fixture, chain: &Bytes, in_amount: i128, min_out: i128) {
    let result = enforce(
        f,
        &f.account,
        &f.router,
        "swap_chained",
        chain,
        in_amount,
        min_out,
    );
    assert_eq!(result, Ok(()));
}

/// Default rule: sell 10 XLM per run, budget 30 XLM, every 60 s, 100 bps slip.
fn default_rule(f: &Fixture) {
    create_dca(
        f,
        &f.xlm,
        &f.quote,
        10 * XLM_UNIT,
        30 * XLM_UNIT,
        60,
        100,
        0,
    );
}

// ----------------------------------------------------------------------
// Constructor, views and rule creation
// ----------------------------------------------------------------------

#[test]
fn constructor_pins_testnet_pair_and_config() {
    let f = setup_with(100, 300);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let config: PolicyConfig = client.get_config();
    assert_eq!(config.account, f.account);
    assert_eq!(config.xlm, Address::from_str(&f.env, TESTNET_XLM_SAC));
    assert_eq!(
        config.quote_asset,
        Address::from_str(&f.env, TESTNET_USDC_SAC)
    );
    assert_eq!(config.router, f.router);
    assert_eq!(config.oracle, f.oracle);
    assert_eq!(config.max_slippage_bps, 100);
    assert_eq!(config.max_oracle_age_secs, 300);
    assert!(!client.is_paused());
    assert_eq!(client.get_rule(), None);
}

#[test]
fn constructor_rejects_bad_limits_and_wrong_quote() {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let account = Address::generate(&env);
    let quote = Address::from_str(&env, TESTNET_USDC_SAC);
    let router = Address::generate(&env);
    let oracle = Address::generate(&env);

    let wrong_quote = env.register(MockToken, (&account,));
    let wrong_quote_result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &wrong_quote, &router, &oracle, &200u32, &300u64),
        );
    }));
    assert!(wrong_quote_result.is_err());

    let high_slip = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &quote, &router, &oracle, &201u32, &300u64),
        );
    }));
    assert!(high_slip.is_err());

    let zero_age = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &quote, &router, &oracle, &200u32, &0u64),
        );
    }));
    assert!(zero_age.is_err());

    let old_age = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &quote, &router, &oracle, &200u32, &301u64),
        );
    }));
    assert!(old_age.is_err());
}

#[test]
fn create_dca_requires_account_auth() {
    let f = setup();
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    f.env.mock_auths(&[]);
    assert!(client
        .try_create_dca(
            &f.xlm,
            &f.quote,
            &(10 * XLM_UNIT),
            &(30 * XLM_UNIT),
            &60,
            &100,
            &0,
        )
        .is_err());
    assert!(client.try_cancel_rule().is_err());
    assert!(client.try_set_paused(&true).is_err());
    assert_eq!(client.get_rule(), None);
}

fn try_create(
    f: &Fixture,
    token_in: &Address,
    token_out: &Address,
    amount_per_run: i128,
    total_budget: i128,
    interval_secs: u64,
    max_slippage_bps: u32,
    expires_at: u64,
) -> Result<(), Error> {
    let args: Vec<Val> = (
        token_in.clone(),
        token_out.clone(),
        amount_per_run,
        total_budget,
        interval_secs,
        max_slippage_bps,
        expires_at,
    )
        .into_val(&f.env);
    expect_account_call(&f.env, &f.account, &f.policy_id, "create_dca", args);
    let result = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id).try_create_dca(
        token_in,
        token_out,
        &amount_per_run,
        &total_budget,
        &interval_secs,
        &max_slippage_bps,
        &expires_at,
    );
    match result {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => panic!("result decode failed"),
        Err(Ok(err)) => Err(err),
        Err(Err(_)) => panic!("contract call trapped"),
    }
}

#[test]
fn create_dca_rejects_bad_inputs_without_state() {
    let f = setup_with(100, 300);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let other = Address::generate(&f.env);

    assert_eq!(
        try_create(&f, &f.xlm, &other, 10 * XLM_UNIT, 30 * XLM_UNIT, 60, 100, 0),
        Err(Error::UnsupportedAsset)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.xlm, 10 * XLM_UNIT, 30 * XLM_UNIT, 60, 100, 0),
        Err(Error::UnsupportedAsset)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 1_000, 30 * XLM_UNIT, 60, 100, 0),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 10 * XLM_UNIT, 5 * XLM_UNIT, 60, 100, 0),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 10 * XLM_UNIT, 30 * XLM_UNIT, 59, 100, 0),
        Err(Error::InvalidInterval)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 10 * XLM_UNIT, 30 * XLM_UNIT, 60, 101, 0),
        Err(Error::InvalidSlippage)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 10 * XLM_UNIT, 30 * XLM_UNIT, 60, 100, 201),
        Err(Error::Expired)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 10 * XLM_UNIT, 30 * XLM_UNIT, 60, 100, NOW),
        Err(Error::Expired)
    );
    assert_eq!(client.get_rule(), None);

    // Valid rule.
    default_rule(&f);
    let rule: DcaRule = client.get_rule().unwrap();
    assert_eq!(rule.token_in, f.xlm);
    assert_eq!(rule.token_out, f.quote);
    assert_eq!(rule.amount_in, 10 * XLM_UNIT);
    assert_eq!(rule.remaining_in, 30 * XLM_UNIT);
    assert_eq!(rule.interval_secs, 60);
    assert_eq!(rule.next_run_at, NOW + 60);
    assert_eq!(rule.max_slippage_bps, 100);
    assert_eq!(rule.expires_at, 0);
    assert_eq!(rule.status, RuleStatus::Active);
    assert_eq!(rule.created_at, NOW);

    // A second active rule is rejected and leaves the first unchanged.
    assert_eq!(
        try_create(&f, &f.quote, &f.xlm, XLM_UNIT, 2 * XLM_UNIT, 60, 100, 0),
        Err(Error::RuleAlreadyActive)
    );
    assert_eq!(client.get_rule().unwrap(), rule);

    // A cancelled rule can be replaced.
    cancel_rule(&f);
    let cancelled = client.get_rule().unwrap();
    assert_eq!(cancelled.status, RuleStatus::Cancelled);
    create_dca(&f, &f.quote, &f.xlm, XLM_UNIT, 2 * XLM_UNIT, 60, 100, 0);
    let replaced = client.get_rule().unwrap();
    assert_eq!(replaced.token_in, f.quote);
    assert_eq!(replaced.token_out, f.xlm);
    assert_eq!(replaced.status, RuleStatus::Active);
}

// ----------------------------------------------------------------------
// Enforce checks and DCA lifecycle
// ----------------------------------------------------------------------

#[test]
fn enforce_sell_xlm_three_runs_and_completes() {
    let f = setup();
    default_rule(&f);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);

    // Not due at creation time.
    let early = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(early, Err(Error::NotDue));
    assert_eq!(client.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);

    // Run 1 at NOW + 60. 10 XLM at 0.10 = 1 USDC = 10_000_000 raw.
    // 100 bps floor = 9_900_000 raw.
    f.env.ledger().set_timestamp(NOW + 60);
    let below = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_899_999,
    );
    assert_eq!(below, Err(Error::SlippageTooHigh));
    assert_eq!(client.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);

    enforce_ok(&f, &chain, 10 * XLM_UNIT, 9_900_000);
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 20 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 120);
    assert_eq!(rule.status, RuleStatus::Active);

    // Second run in the same interval is blocked.
    let same_time = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(same_time, Err(Error::NotDue));
    assert_eq!(client.get_rule().unwrap().remaining_in, 20 * XLM_UNIT);

    // Run 2.
    f.env.ledger().set_timestamp(NOW + 120);
    MockOracleClient::new(&f.env, &f.oracle).set_price(&XLM_PRICE_RAW, &(NOW + 120));
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 9_900_000);
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 10 * XLM_UNIT);
    assert_eq!(rule.status, RuleStatus::Active);

    // Run 3 uses the last budget and completes.
    f.env.ledger().set_timestamp(NOW + 180);
    MockOracleClient::new(&f.env, &f.oracle).set_price(&XLM_PRICE_RAW, &(NOW + 180));
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 9_900_000);
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 0);
    assert_eq!(rule.status, RuleStatus::Completed);

    // Completed rule cannot run again.
    let after = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(after, Err(Error::RuleNotActive));
}

#[test]
fn enforce_buy_side_uses_inverted_floor() {
    let f = setup();
    create_dca(
        &f,
        &f.quote,
        &f.xlm,
        XLM_UNIT,          // 1 USDC per run
        3 * XLM_UNIT,      // budget 3 USDC
        60,
        100,
        0,
    );
    let chain = chain_xdr(&f.env, &f.quote, &f.xlm);
    f.env.ledger().set_timestamp(NOW + 60);

    // 1 USDC at 0.10 = 10 XLM = 100_000_000 raw XLM. Floor 100 bps = 99_000_000.
    let below = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        XLM_UNIT,
        98_999_999,
    );
    assert_eq!(below, Err(Error::SlippageTooHigh));

    enforce_ok(&f, &chain, XLM_UNIT, 99_000_000);
    let rule = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id)
        .get_rule()
        .unwrap();
    assert_eq!(rule.remaining_in, 2 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 120);
}

#[test]
fn enforce_rejects_wrong_call_shape_and_bad_chain() {
    let f = setup();
    default_rule(&f);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    f.env.ledger().set_timestamp(NOW + 60);

    let wrong_user = enforce(
        &f,
        &Address::generate(&f.env),
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(wrong_user, Err(Error::InvalidAccount));

    let wrong_target = enforce(
        &f,
        &f.account,
        &Address::generate(&f.env),
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(wrong_target, Err(Error::InvalidTarget));

    let wrong_fn = enforce(
        &f,
        &f.account,
        &f.router,
        "swap",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(wrong_fn, Err(Error::InvalidFunction));

    let wrong_amount = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        11 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(wrong_amount, Err(Error::InvalidAmount));

    let tiny_min_out = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        0,
    );
    assert_eq!(tiny_min_out, Err(Error::InvalidAmount));

    // Wrong final token.
    let wrong_last = chain_xdr(&f.env, &f.quote, &f.xlm);
    let result = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &wrong_last,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(result, Err(Error::InvalidSwapChain));

    // More than four hops.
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
    let bad_chain = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &hops.to_xdr(&f.env),
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(bad_chain, Err(Error::InvalidSwapChain));

    // Valid XDR that is not a swap-chain vector.
    let wrong_type = Vec::<u32>::new(&f.env).to_xdr(&f.env);
    let wrong_xdr = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &wrong_type,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(wrong_xdr, Err(Error::InvalidSwapChain));

    // Nothing advanced on any failed call.
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 30 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 60);
    assert_eq!(rule.status, RuleStatus::Active);
}

#[test]
fn enforce_rejects_stale_oracle_bad_timestamp_and_expiry() {
    let f = setup();
    default_rule(&f);
    let oracle = MockOracleClient::new(&f.env, &f.oracle);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    f.env.ledger().set_timestamp(NOW + 60);

    // Oracle updated at NOW, max age 300 s. At NOW + 361 it is stale.
    f.env.ledger().set_timestamp(NOW + 361);
    let stale = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(stale, Err(Error::StaleOracle));

    // Future timestamp more than 60 s ahead is rejected.
    f.env.ledger().set_timestamp(NOW + 60);
    oracle.set_price(&XLM_PRICE_RAW, &(NOW + 121));
    let future = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(future, Err(Error::StaleOracle));

    // Expired rule: re-create with an expiry after the old one is cancelled.
    oracle.set_price(&XLM_PRICE_RAW, &NOW);
    f.env.ledger().set_timestamp(NOW);
    cancel_rule(&f);
    create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM_UNIT,
        30 * XLM_UNIT,
        60,
        100,
        NOW + 100,
    );
    f.env.ledger().set_timestamp(NOW + 101);
    oracle.set_price(&XLM_PRICE_RAW, &(NOW + 101));
    let expired = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(expired, Err(Error::Expired));
}

#[test]
fn enforce_rejects_low_balance_pause_and_cancel() {
    let f = setup();
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);

    // Rule wants 200 XLM, account holds 100 XLM. Floor for 200 XLM at 0.10
    // (slippage 0) is 200_000_000 raw USDC.
    create_dca(
        &f,
        &f.xlm,
        &f.quote,
        200 * XLM_UNIT,
        200 * XLM_UNIT,
        60,
        0,
        0,
    );
    f.env.ledger().set_timestamp(NOW + 60);
    let low = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        200 * XLM_UNIT,
        200_000_000,
    );
    assert_eq!(low, Err(Error::InsufficientBalance));
    assert_eq!(client.get_rule().unwrap().remaining_in, 200 * XLM_UNIT);

    // Replace with a fundable rule.
    cancel_rule(&f);
    create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM_UNIT,
        30 * XLM_UNIT,
        60,
        100,
        0,
    );
    f.env.ledger().set_timestamp(NOW + 60);

    set_paused(&f, true);
    let paused = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(paused, Err(Error::Paused));
    assert_eq!(client.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);

    set_paused(&f, false);
    cancel_rule(&f);
    let cancelled = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(cancelled, Err(Error::RuleNotActive));

    // A second cancel fails.
    let args = Vec::<Val>::new(&f.env);
    expect_account_call(&f.env, &f.account, &f.policy_id, "cancel_rule", args);
    let second = client.try_cancel_rule();
    assert!(matches!(second, Err(Ok(Error::RuleNotActive))));
}

#[test]
fn enforce_without_rule_fails_closed() {
    let f = setup();
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    f.env.ledger().set_timestamp(NOW + 60);
    let result = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(result, Err(Error::RuleNotFound));
}

// ----------------------------------------------------------------------
// Deterministic property tests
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

#[test]
fn fuzz_floor_invariants() {
    let mut rng = Lcg::new(0x5117);
    for _ in 0..1_000 {
        let amount_in = rng.range(1, 1_000_000_000_000) as i128;
        let price7 = rng.range(1, 100_000_000_000) as i128;
        let bps = rng.range(0, 200) as u32;
        for sell_xlm in [true, false] {
            let expected = crate::expected_out(amount_in, price7, sell_xlm).unwrap();
            let floor =
                SmartAccountDcaPolicy::oracle_floor(amount_in, price7, sell_xlm, bps).unwrap();
            assert!(floor >= 0);
            assert!(floor <= expected);
            assert_eq!(floor, expected * (10_000 - bps as i128) / 10_000);
            let lower_bps = if bps == 0 { 0 } else { bps - 1 };
            let higher_floor =
                SmartAccountDcaPolicy::oracle_floor(amount_in, price7, sell_xlm, lower_bps)
                    .unwrap();
            assert!(higher_floor >= floor);
        }
    }
    assert_eq!(
        SmartAccountDcaPolicy::oracle_floor(0, PRICE7, true, 0),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        SmartAccountDcaPolicy::oracle_floor(XLM_UNIT, 0, true, 0),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        SmartAccountDcaPolicy::oracle_floor(XLM_UNIT, PRICE7, true, 201),
        Err(Error::InvalidSlippage)
    );
    assert_eq!(crate::normalize_price(0, 14), Err(Error::InvalidAmount));
    assert_eq!(
        crate::expected_out(i128::MAX, i128::MAX, true),
        Err(Error::MathOverflow)
    );
}
