use crate::{
    Asset, DcaRule, Error, PolicyConfig, PriceData, RuleStatus, SmartAccountDcaPolicy,
    SmartAccountDcaPolicyClient, TESTNET_USDC_SAC, TESTNET_XLM_SAC,
};

use soroban_sdk::auth::{Context, ContractContext, CustomAccountInterface};
use soroban_sdk::testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::xdr::{
    InvokeContractArgs, Limits, ReadXdr, ScError, ScVal, SorobanAddressCredentials,
    SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
    SorobanCredentials, ToXdr, VecM,
};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, crypto::Hash, panic_with_error, vec,
    Address, Bytes, BytesN, ConversionError, Env, IntoVal, InvokeError, Map, String, Symbol,
    TryFromVal, Val, Vec,
};
use stellar_accounts::smart_account::{
    self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, Signer, SmartAccount,
    SmartAccountError,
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
// Minimal OpenZeppelin smart account and router for the auth-path test
// ----------------------------------------------------------------------

#[contract]
pub struct TestSmartAccount;

#[contractimpl]
impl TestSmartAccount {
    pub fn __constructor(e: &Env, targets: Vec<Address>, policy: Address) {
        let mut policies = Map::new(e);
        let install_param: Val = Val::from_void().into();
        policies.set(policy, install_param);
        let signers = Vec::<Signer>::new(e);
        for target in targets.iter() {
            smart_account::add_context_rule(
                e,
                &ContextRuleType::CallContract(target),
                &String::from_str(e, "dca_policy"),
                None,
                &signers,
                &policies,
            );
        }
    }
}

#[contractimpl]
impl CustomAccountInterface for TestSmartAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for TestSmartAccount {}

#[contract]
pub struct MockSwapRouter;

#[contractimpl]
impl MockSwapRouter {
    pub fn swap_chained(
        _env: Env,
        user: Address,
        _swaps_chain: Bytes,
        _token_in: Address,
        _in_amount: u128,
        out_min: u128,
    ) -> u128 {
        user.require_auth();
        out_min
    }
}

// ----------------------------------------------------------------------
// Constants, fixture and helpers
// ----------------------------------------------------------------------

const SWAP_RULE_ID: u32 = 1;
const XLM_FEE_RULE_ID: u32 = 2;
const QUOTE_FEE_RULE_ID: u32 = 3;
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
    fee_to: Address,
    swap_rule: ContextRule,
    xlm_fee_rule: ContextRule,
    quote_fee_rule: ContextRule,
}

fn test_rule(env: &Env, id: u32, target: &Address) -> ContextRule {
    ContextRule {
        id,
        context_type: ContextRuleType::CallContract(target.clone()),
        name: String::from_str(env, "dca_rule"),
        signers: Vec::new(env),
        signer_ids: Vec::new(env),
        policies: Vec::new(env),
        policy_ids: Vec::new(env),
        valid_until: None,
    }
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
    setup_with_fee(max_slippage_bps, max_oracle_age_secs, 0)
}

fn setup_with_fee(max_slippage_bps: u32, max_oracle_age_secs: u64, keeper_fee_bps: u32) -> Fixture {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let account = Address::generate(&env);
    let admin = Address::generate(&env);
    let router = Address::generate(&env);
    let fee_to = Address::generate(&env);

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
            &keeper_fee_bps,
        ),
    );

    let swap_rule = test_rule(&env, SWAP_RULE_ID, &router);
    let xlm_fee_rule = test_rule(&env, XLM_FEE_RULE_ID, &xlm);
    let quote_fee_rule = test_rule(&env, QUOTE_FEE_RULE_ID, &quote);
    {
        env.mock_all_auths();
        let client = SmartAccountDcaPolicyClient::new(&env, &policy_id);
        let install_param: Val = Val::from_void().into();
        client.install(&install_param, &swap_rule, &account);
        client.install(&install_param, &xlm_fee_rule, &account);
        client.install(&install_param, &quote_fee_rule, &account);
        env.set_auths(&[]);
    }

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
        fee_to,
        swap_rule,
        xlm_fee_rule,
        quote_fee_rule,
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
    create_dca_to(
        f,
        token_in,
        token_out,
        amount_per_run,
        total_budget,
        interval_secs,
        max_slippage_bps,
        expires_at,
        &f.fee_to,
    );
}

#[allow(clippy::too_many_arguments)]
fn create_dca_to(
    f: &Fixture,
    token_in: &Address,
    token_out: &Address,
    amount_per_run: i128,
    total_budget: i128,
    interval_secs: u64,
    max_slippage_bps: u32,
    expires_at: u64,
    keeper_fee_to: &Address,
) {
    let args: Vec<Val> = (
        token_in.clone(),
        token_out.clone(),
        amount_per_run,
        total_budget,
        interval_secs,
        max_slippage_bps,
        expires_at,
        keeper_fee_to.clone(),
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
        keeper_fee_to,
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

fn context_call(env: &Env, target: &Address, fn_name: &str, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext {
        contract: target.clone(),
        fn_name: Symbol::new(env, fn_name),
        args,
    })
}

fn contract_error(code: u32) -> Error {
    match code {
        1 => Error::Paused,
        2 => Error::RuleNotFound,
        3 => Error::RuleNotActive,
        4 => Error::RuleAlreadyActive,
        5 => Error::NotDue,
        6 => Error::Expired,
        7 => Error::StaleOracle,
        8 => Error::SlippageTooHigh,
        9 => Error::InvalidAmount,
        10 => Error::InvalidInterval,
        11 => Error::UnsupportedAsset,
        12 => Error::InsufficientBalance,
        13 => Error::MathOverflow,
        14 => Error::InvalidSlippage,
        15 => Error::InvalidTarget,
        16 => Error::InvalidFunction,
        17 => Error::InvalidSwapChain,
        18 => Error::Reentrancy,
        19 => Error::InvalidAccount,
        20 => Error::InvalidKeeperFee,
        21 => Error::InvalidFeeToken,
        22 => Error::InvalidFeeRecipient,
        23 => Error::FeeAboveCap,
        24 => Error::FeeNotAvailable,
        25 => Error::AlreadyInstalled,
        26 => Error::NotInstalled,
        27 => Error::InvalidContext,
        _ => panic!("unknown contract error code"),
    }
}

fn map_policy_result(
    result: Result<Result<(), ConversionError>, Result<soroban_sdk::Error, InvokeError>>,
) -> Result<(), Error> {
    match result {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => panic!("result decode failed"),
        Err(Ok(host_error)) => match ScError::try_from(host_error) {
            Ok(ScError::Contract(code)) => Err(contract_error(code)),
            other => panic!("unexpected host error: {other:?}"),
        },
        Err(Err(invoke_error)) => panic!("contract call trapped: {invoke_error:?}"),
    }
}

fn run_enforce(f: &Fixture, context: Context, rule: &ContextRule) -> Result<(), Error> {
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let signers = Vec::<Signer>::new(&f.env);
    f.env.mock_all_auths();
    let result = client.try_enforce(&context, &signers, rule, &f.account);
    f.env.set_auths(&[]);
    map_policy_result(result)
}

#[allow(clippy::too_many_arguments)]
fn enforce_for_token(
    f: &Fixture,
    token_in: &Address,
    user: &Address,
    target: &Address,
    fn_name: &str,
    chain: &Bytes,
    in_amount: i128,
    min_out: i128,
) -> Result<(), Error> {
    let args: Vec<Val> = (
        user.clone(),
        chain.clone(),
        token_in.clone(),
        in_amount as u128,
        min_out as u128,
    )
        .into_val(&f.env);
    let context = context_call(&f.env, target, fn_name, args);
    run_enforce(f, context, &f.swap_rule)
}

#[allow(clippy::too_many_arguments)]
fn enforce(
    f: &Fixture,
    user: &Address,
    target: &Address,
    fn_name: &str,
    chain: &Bytes,
    in_amount: i128,
    min_out: i128,
) -> Result<(), Error> {
    enforce_for_token(
        f, &f.xlm, user, target, fn_name, chain, in_amount, min_out,
    )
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

fn enforce_ok_for_token(
    f: &Fixture,
    token_in: &Address,
    chain: &Bytes,
    in_amount: i128,
    min_out: i128,
) {
    let result = enforce_for_token(
        f,
        token_in,
        &f.account,
        &f.router,
        "swap_chained",
        chain,
        in_amount,
        min_out,
    );
    assert_eq!(result, Ok(()));
}

fn enforce_fee(
    f: &Fixture,
    from: &Address,
    token: &Address,
    recipient: &Address,
    amount: i128,
) -> Result<(), Error> {
    let args: Vec<Val> = (from.clone(), recipient.clone(), amount).into_val(&f.env);
    let context = context_call(&f.env, token, "transfer", args);
    let rule = if token == &f.xlm {
        &f.xlm_fee_rule
    } else {
        &f.quote_fee_rule
    };
    run_enforce(f, context, rule)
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
    let f = setup_with_fee(100, 300, 25);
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
    assert_eq!(config.keeper_fee_bps, 25);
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
            (&account, &wrong_quote, &router, &oracle, &200u32, &300u64, &0u32),
        );
    }));
    assert!(wrong_quote_result.is_err());

    let high_slip = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &quote, &router, &oracle, &201u32, &300u64, &0u32),
        );
    }));
    assert!(high_slip.is_err());

    let zero_age = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &quote, &router, &oracle, &200u32, &0u64, &0u32),
        );
    }));
    assert!(zero_age.is_err());

    let old_age = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &quote, &router, &oracle, &200u32, &301u64, &0u32),
        );
    }));
    assert!(old_age.is_err());

    let high_fee = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            SmartAccountDcaPolicy,
            (&account, &quote, &router, &oracle, &200u32, &300u64, &101u32),
        );
    }));
    assert!(high_fee.is_err());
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
            &f.fee_to,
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
    try_create_to(
        f,
        token_in,
        token_out,
        amount_per_run,
        total_budget,
        interval_secs,
        max_slippage_bps,
        expires_at,
        &f.fee_to,
    )
}

#[allow(clippy::too_many_arguments)]
fn try_create_to(
    f: &Fixture,
    token_in: &Address,
    token_out: &Address,
    amount_per_run: i128,
    total_budget: i128,
    interval_secs: u64,
    max_slippage_bps: u32,
    expires_at: u64,
    keeper_fee_to: &Address,
) -> Result<(), Error> {
    let args: Vec<Val> = (
        token_in.clone(),
        token_out.clone(),
        amount_per_run,
        total_budget,
        interval_secs,
        max_slippage_bps,
        expires_at,
        keeper_fee_to.clone(),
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
        keeper_fee_to,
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
    assert_eq!(rule.keeper_fee_to, f.fee_to);
    assert_eq!(rule.status, RuleStatus::Active);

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

#[test]
fn create_dca_uses_config_slippage_cap_and_exact_minimums() {
    let f = setup_with(50, 300);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);

    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 10 * XLM_UNIT, 30 * XLM_UNIT, 60, 51, 0),
        Err(Error::InvalidSlippage)
    );
    assert_eq!(
        try_create(&f, &f.xlm, &f.quote, 9_999_999, 30 * XLM_UNIT, 60, 50, 0),
        Err(Error::InvalidAmount)
    );

    create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10_000_000,
        25_000_000,
        60,
        50,
        0,
    );
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.amount_in, 10_000_000);
    assert_eq!(rule.remaining_in, 25_000_000);
    assert_eq!(rule.max_slippage_bps, 50);
    assert_eq!(rule.next_run_at, NOW + 60);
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
    let below = enforce_for_token(
        &f,
        &f.quote,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        XLM_UNIT,
        98_999_999,
    );
    assert_eq!(below, Err(Error::SlippageTooHigh));

    enforce_ok_for_token(&f, &f.quote, &chain, XLM_UNIT, 99_000_000);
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

    // Empty chain.
    let empty: Vec<(Vec<Address>, BytesN<32>, Address)> = Vec::new(&f.env);
    let empty_chain = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &empty.to_xdr(&f.env),
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(empty_chain, Err(Error::InvalidSwapChain));

    // Hop with three tokens is not a two-token pool.
    let three_tokens: Vec<(Vec<Address>, BytesN<32>, Address)> = vec![
        &f.env,
        (
            vec![&f.env, f.xlm.clone(), f.quote.clone(), f.quote.clone()],
            BytesN::from_array(&f.env, &[9u8; 32]),
            f.quote.clone(),
        ),
    ];
    let bad_hop = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &three_tokens.to_xdr(&f.env),
        10 * XLM_UNIT,
        9_900_000,
    );
    assert_eq!(bad_hop, Err(Error::InvalidSwapChain));

    // Nothing advanced on any failed call.
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 30 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 60);
    assert_eq!(rule.status, RuleStatus::Active);

    // A valid two-hop chain is accepted.
    let mid = Address::generate(&f.env);
    let hop1: (Vec<Address>, BytesN<32>, Address) = (
        vec![&f.env, f.xlm.clone(), mid.clone()],
        BytesN::from_array(&f.env, &[11u8; 32]),
        mid.clone(),
    );
    let hop2: (Vec<Address>, BytesN<32>, Address) = (
        vec![&f.env, mid, f.quote.clone()],
        BytesN::from_array(&f.env, &[12u8; 32]),
        f.quote.clone(),
    );
    let two_hop: Vec<(Vec<Address>, BytesN<32>, Address)> = vec![&f.env, hop1, hop2];
    enforce_ok(&f, &two_hop.to_xdr(&f.env), 10 * XLM_UNIT, 9_900_000);
    assert_eq!(client.get_rule().unwrap().remaining_in, 20 * XLM_UNIT);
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
fn enforce_accepts_oracle_at_exact_max_age_and_rejects_one_second_older() {
    let f = setup();
    default_rule(&f);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);

    // Oracle updated at NOW, max age 300 s. At NOW + 301 it is stale.
    f.env.ledger().set_timestamp(NOW + 301);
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
    assert_eq!(client.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);

    // At exactly NOW + 300 the oracle is still fresh.
    f.env.ledger().set_timestamp(NOW + 300);
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 9_900_000);
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 20 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 120);
}

#[test]
fn enforce_accepts_oracle_at_exact_future_tolerance_and_rejects_one_second_beyond() {
    let f = setup();
    default_rule(&f);
    let oracle = MockOracleClient::new(&f.env, &f.oracle);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    f.env.ledger().set_timestamp(NOW + 60);

    // Future oracle time 61 s ahead is rejected (tolerance is 60 s).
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
    assert_eq!(client.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);

    // Future oracle time exactly 60 s ahead is accepted.
    oracle.set_price(&XLM_PRICE_RAW, &(NOW + 120));
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 9_900_000);
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 20 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 120);
}

#[test]
fn enforce_accepts_at_exact_expiry_and_rejects_one_second_after() {
    let f = setup();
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
    let oracle = MockOracleClient::new(&f.env, &f.oracle);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);

    // At exactly expires_at the rule is still active.
    f.env.ledger().set_timestamp(NOW + 100);
    oracle.set_price(&XLM_PRICE_RAW, &(NOW + 100));
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 9_900_000);
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 20 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 120);

    // One second after expires_at the rule is expired.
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
    assert_eq!(client.get_rule().unwrap().remaining_in, 20 * XLM_UNIT);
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
// Keeper fee limits and recipient checks
// ----------------------------------------------------------------------

#[test]
fn create_dca_rejects_account_and_policy_as_fee_recipient() {
    let f = setup();
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);

    assert_eq!(
        try_create_to(
            &f,
            &f.xlm,
            &f.quote,
            10 * XLM_UNIT,
            30 * XLM_UNIT,
            60,
            100,
            0,
            &f.account,
        ),
        Err(Error::InvalidFeeRecipient)
    );
    assert_eq!(
        try_create_to(
            &f,
            &f.xlm,
            &f.quote,
            10 * XLM_UNIT,
            30 * XLM_UNIT,
            60,
            100,
            0,
            &f.policy_id,
        ),
        Err(Error::InvalidFeeRecipient)
    );
    assert_eq!(client.get_rule(), None);
}

#[test]
fn enforce_fee_rejects_before_swap_wrong_fields_and_cap() {
    let f = setup_with_fee(200, 300, 25);
    default_rule(&f);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    f.env.ledger().set_timestamp(NOW + 60);

    // No fee claim before a swap is enforced.
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 25_000),
        Err(Error::FeeNotAvailable)
    );

    // 10 XLM at 0.10 = 10_000_000 raw USDC; 25 bps cap = 25_000.
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 10_000_000);

    assert_eq!(
        enforce_fee(
            &f,
            &Address::generate(&f.env),
            &f.quote,
            &f.fee_to,
            25_000,
        ),
        Err(Error::InvalidAccount)
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.xlm, &f.fee_to, 25_000),
        Err(Error::InvalidFeeToken)
    );
    assert_eq!(
        enforce_fee(
            &f,
            &f.account,
            &f.quote,
            &Address::generate(&f.env),
            25_000,
        ),
        Err(Error::InvalidFeeRecipient)
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 0),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 25_001),
        Err(Error::FeeAboveCap)
    );

    // The exact cap works once, then the allowance is consumed.
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 25_000),
        Ok(())
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 25_000),
        Err(Error::FeeNotAvailable)
    );
}

#[test]
fn get_pending_fee_view_tracks_allowance() {
    let f = setup_with_fee(200, 300, 25);
    default_rule(&f);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    f.env.ledger().set_timestamp(NOW + 60);

    assert_eq!(client.get_pending_fee(), None);
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 10_000_000);
    let pending = client.get_pending_fee().unwrap();
    assert_eq!(pending.token, f.quote);
    assert_eq!(pending.recipient, f.fee_to);
    assert_eq!(pending.max_amount, 25_000);

    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 25_000),
        Ok(())
    );
    assert_eq!(client.get_pending_fee(), None);
}

#[test]
fn enforce_rejects_when_fee_would_push_net_below_floor() {
    let f = setup_with_fee(200, 300, 100); // 1% fee, the cap
    default_rule(&f);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    f.env.ledger().set_timestamp(NOW + 60);

    // Floor is 9_900_000. min_out 9_950_000 gives a 99_500 fee cap, and
    // 9_950_000 - 99_500 = 9_850_500 is below the floor.
    let result = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &chain,
        10 * XLM_UNIT,
        9_950_000,
    );
    assert_eq!(result, Err(Error::SlippageTooHigh));
    assert_eq!(client.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 99_500),
        Err(Error::FeeNotAvailable)
    );

    // min_out 10_000_000 with 1% fee leaves exactly the 9_900_000 floor.
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 10_000_000);
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 100_001),
        Err(Error::FeeAboveCap)
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 100_000),
        Ok(())
    );
}

#[test]
fn zero_keeper_fee_leaves_no_pending_fee() {
    let f = setup();
    default_rule(&f);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    f.env.ledger().set_timestamp(NOW + 60);

    enforce_ok(&f, &chain, 10 * XLM_UNIT, 9_900_000);
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 1),
        Err(Error::FeeNotAvailable)
    );
}

// ----------------------------------------------------------------------
// OpenZeppelin Policy install and auth-path tests
// ----------------------------------------------------------------------

fn oz_auth_entry(
    env: &Env,
    account: &Address,
    rule_id: u32,
    nonce: i64,
    root_invocation: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    let payload = AuthPayload {
        signers: Map::new(env),
        context_rule_ids: vec![env, rule_id],
    };
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: account.clone().into(),
            nonce,
            signature_expiration_ledger: 100,
            signature: to_scval(env, payload),
        }),
        root_invocation,
    }
}

fn to_scval<T: IntoVal<Env, Val>>(env: &Env, value: T) -> ScVal {
    ScVal::try_from_val(env, &value.into_val(env)).unwrap()
}

#[test]
fn typescript_auth_payload_fixture_decodes_to_contract_auth_payload() {
    // The SDK test checks that `buildOpenZeppelinAuthPayload(2)` produces this
    // fixture. Decode the same bytes with the Rust `AuthPayload` type used by
    // the OpenZeppelin Policy auth path.
    let fixture = include_str!("../testdata/openzeppelin-auth-payload-rule-2.b64").trim();
    let env = Env::default();
    let scval = ScVal::from_xdr_base64(fixture, Limits::none()).unwrap();
    let val = Val::try_from_val(&env, &scval).unwrap();
    let payload = AuthPayload::try_from_val(&env, &val).unwrap();
    assert!(payload.signers.is_empty());
    assert_eq!(payload.context_rule_ids, vec![&env, 2]);
    assert_eq!(to_scval(&env, payload), scval);
}

fn contract_fn(
    contract: &Address,
    name: &str,
    args: std::vec::Vec<ScVal>,
) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: contract.into(),
            function_name: name.try_into().unwrap(),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: VecM::default(),
    }
}

struct OzFixture {
    env: Env,
    account: Address,
    policy_id: Address,
    xlm: Address,
    quote: Address,
    router: Address,
    fee_to: Address,
    swap_rule_id: u32,
    xlm_rule_id: u32,
    quote_rule_id: u32,
}

fn setup_oz() -> OzFixture {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let account = Address::generate(&env);
    let admin = Address::generate(&env);
    let fee_to = Address::generate(&env);

    let xlm = Address::from_str(&env, TESTNET_XLM_SAC);
    env.register_at(&xlm, MockToken, (&admin,));
    let quote = Address::from_str(&env, TESTNET_USDC_SAC);
    env.register_at(&quote, MockToken, (&admin,));
    let oracle = env.register(MockOracle, (XLM_PRICE_RAW, NOW, FEED_DECIMALS));
    let router = env.register(MockSwapRouter, ());
    let policy_id = env.register(
        SmartAccountDcaPolicy,
        (
            &account,
            &quote,
            &router,
            &oracle,
            &200u32,
            &300u64,
            &25u32,
        ),
    );

    env.mock_all_auths();
    env.register_at(
        &account,
        TestSmartAccount,
        (
            vec![&env, router.clone(), xlm.clone(), quote.clone()],
            policy_id.clone(),
        ),
    );
    SmartAccountDcaPolicyClient::new(&env, &policy_id).create_dca(
        &xlm,
        &quote,
        &(10 * XLM_UNIT),
        &(30 * XLM_UNIT),
        &60,
        &100,
        &0,
        &fee_to,
    );

    mint_mock(&env, &admin, &xlm, &account, 100 * XLM_UNIT);
    mint_mock(&env, &admin, &quote, &account, 5_000_000_000);

    let account_client = TestSmartAccountClient::new(&env, &account);
    let swap_rule_id = account_client.get_context_rule(&0).id;
    let xlm_rule_id = account_client.get_context_rule(&1).id;
    let quote_rule_id = account_client.get_context_rule(&2).id;

    OzFixture {
        env,
        account,
        policy_id,
        xlm,
        quote,
        router,
        fee_to,
        swap_rule_id,
        xlm_rule_id,
        quote_rule_id,
    }
}

#[test]
fn oz_install_rejects_bad_rules_and_uninstall_clears_rule() {
    let f = setup();
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let install_param: Val = Val::from_void().into();
    let wrong = test_rule(&f.env, 99, &Address::generate(&f.env));

    f.env.mock_all_auths();
    let duplicate = map_policy_result(client.try_install(
        &install_param,
        &f.swap_rule,
        &f.account,
    ));
    let bad_target = map_policy_result(client.try_install(
        &install_param,
        &wrong,
        &f.account,
    ));
    let wrong_account = map_policy_result(client.try_install(
        &install_param,
        &test_rule(&f.env, 100, &f.router),
        &Address::generate(&f.env),
    ));
    f.env.set_auths(&[]);
    assert_eq!(duplicate, Err(Error::AlreadyInstalled));
    assert_eq!(bad_target, Err(Error::InvalidContext));
    assert_eq!(wrong_account, Err(Error::InvalidAccount));

    f.env.mock_all_auths();
    let uninstalled = map_policy_result(client.try_uninstall(&f.swap_rule, &f.account));
    let again = map_policy_result(client.try_uninstall(&f.swap_rule, &f.account));
    f.env.set_auths(&[]);
    assert_eq!(uninstalled, Ok(()));
    assert_eq!(again, Err(Error::NotInstalled));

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
    assert_eq!(result, Err(Error::NotInstalled));
}

#[test]
fn oz_policy_enforces_swap_and_fee_through_smart_account_auth() {
    let f = setup_oz();
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let policy = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let token = MockTokenClient::new(&f.env, &f.quote);

    // A fee transfer before any swap is rejected by the policy.
    let early_fee_args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, f.fee_to.clone()),
        to_scval(&f.env, 25_000i128),
    ];
    let early_fee_root = contract_fn(&f.quote, "transfer", early_fee_args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.quote_rule_id,
        1,
        early_fee_root,
    )]);
    assert!(token
        .try_transfer(&f.account, &f.fee_to, &25_000)
        .is_err());
    assert_eq!(token.balance(&f.fee_to), 0);

    f.env.ledger().set_timestamp(NOW + 60);

    // The keeper calls the router directly with the smart account as user.
    // The router requires the smart account auth, which runs the OZ policy.
    let in_amount: u128 = 10 * XLM_UNIT as u128;
    let min_out: u128 = 10_000_000;
    let swap_args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, chain.clone()),
        to_scval(&f.env, f.xlm.clone()),
        to_scval(&f.env, in_amount),
        to_scval(&f.env, min_out),
    ];
    let swap_root = contract_fn(&f.router, "swap_chained", swap_args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.swap_rule_id,
        2,
        swap_root,
    )]);
    let router = MockSwapRouterClient::new(&f.env, &f.router);
    let out = router.swap_chained(&f.account, &chain, &f.xlm, &in_amount, &min_out);
    assert_eq!(out, min_out);
    let rule = policy.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 20 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 120);

    // The keeper then calls the token transfer with the smart account as from.
    // The token requires the smart account auth, which runs the fee policy.
    let fee_args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, f.fee_to.clone()),
        to_scval(&f.env, 25_000i128),
    ];
    let fee_root = contract_fn(&f.quote, "transfer", fee_args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.quote_rule_id,
        3,
        fee_root,
    )]);
    token.transfer(&f.account, &f.fee_to, &25_000);
    assert_eq!(token.balance(&f.fee_to), 25_000);

    // The same fee cannot be claimed twice.
    let fee_args_again = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, f.fee_to.clone()),
        to_scval(&f.env, 25_000i128),
    ];
    let fee_root_again = contract_fn(&f.quote, "transfer", fee_args_again);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.quote_rule_id,
        4,
        fee_root_again,
    )]);
    assert!(token
        .try_transfer(&f.account, &f.fee_to, &25_000)
        .is_err());
    assert_eq!(token.balance(&f.fee_to), 25_000);
}

#[test]
fn oz_policy_enforces_xlm_fee_through_smart_account_auth() {
    let f = setup_oz();
    let policy = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let xlm = MockTokenClient::new(&f.env, &f.xlm);
    let router = MockSwapRouterClient::new(&f.env, &f.router);

    // Replace the default sell-XLM rule with a buy-XLM rule so the output token
    // (and therefore the fee token) is the pinned XLM SAC.
    f.env.mock_all_auths();
    policy.cancel_rule();
    policy.create_dca(
        &f.quote,
        &f.xlm,
        &(10 * XLM_UNIT),
        &(20 * XLM_UNIT),
        &60,
        &100,
        &0,
        &f.fee_to,
    );
    f.env.set_auths(&[]);

    let chain = chain_xdr(&f.env, &f.quote, &f.xlm);
    f.env.ledger().set_timestamp(NOW + 60);

    // A fee transfer before the swap is rejected on the XLM fee rule too.
    let early_fee_args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, f.fee_to.clone()),
        to_scval(&f.env, 25_000i128),
    ];
    let early_fee_root = contract_fn(&f.xlm, "transfer", early_fee_args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.xlm_rule_id,
        1,
        early_fee_root,
    )]);
    assert!(xlm.try_transfer(&f.account, &f.fee_to, &25_000).is_err());
    assert_eq!(xlm.balance(&f.fee_to), 0);

    // The keeper buys XLM with USDC through the router. The router requires the
    // smart-account auth, which runs the OZ policy swap rule and stores the XLM
    // fee allowance for this run.
    let in_amount: u128 = 10 * XLM_UNIT as u128;
    let min_out: u128 = 1_000_000_000; // 100 XLM; oracle floor is 99 XLM.
    let swap_args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, chain.clone()),
        to_scval(&f.env, f.quote.clone()),
        to_scval(&f.env, in_amount),
        to_scval(&f.env, min_out),
    ];
    let swap_root = contract_fn(&f.router, "swap_chained", swap_args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.swap_rule_id,
        2,
        swap_root,
    )]);
    let out = router.swap_chained(&f.account, &chain, &f.quote, &in_amount, &min_out);
    assert_eq!(out, min_out);
    let rule = policy.get_rule().unwrap();
    assert_eq!(rule.token_out, f.xlm);
    assert_eq!(rule.remaining_in, 10 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 120);

    // A fee above the 25 bps cap (1_000_000_000 * 25 / 10_000) is rejected
    // through the XLM fee rule auth path and leaves the allowance unclaimed.
    let over_cap_args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, f.fee_to.clone()),
        to_scval(&f.env, 2_500_001i128),
    ];
    let over_cap_root = contract_fn(&f.xlm, "transfer", over_cap_args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.xlm_rule_id,
        3,
        over_cap_root,
    )]);
    assert!(xlm
        .try_transfer(&f.account, &f.fee_to, &2_500_001)
        .is_err());
    assert_eq!(xlm.balance(&f.fee_to), 0);

    // A valid fee transfer in XLM uses the XLM fee rule auth path and succeeds.
    let fee_args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, f.fee_to.clone()),
        to_scval(&f.env, 25_000i128),
    ];
    let fee_root = contract_fn(&f.xlm, "transfer", fee_args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.xlm_rule_id,
        4,
        fee_root,
    )]);
    xlm.transfer(&f.account, &f.fee_to, &25_000);
    assert_eq!(xlm.balance(&f.fee_to), 25_000);

    // The same XLM fee cannot be claimed twice.
    let fee_args_again = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, f.fee_to.clone()),
        to_scval(&f.env, 25_000i128),
    ];
    let fee_root_again = contract_fn(&f.xlm, "transfer", fee_args_again);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.xlm_rule_id,
        5,
        fee_root_again,
    )]);
    assert!(xlm.try_transfer(&f.account, &f.fee_to, &25_000).is_err());
    assert_eq!(xlm.balance(&f.fee_to), 25_000);
}

#[test]
fn oz_policy_rejects_swap_through_smart_account_auth_when_rule_fails() {
    let f = setup_oz();
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let policy = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let router = MockSwapRouterClient::new(&f.env, &f.router);
    let in_amount: u128 = 10 * XLM_UNIT as u128;
    let min_out: u128 = 9_899_999;

    // Rule is not due yet at NOW.
    let args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, chain.clone()),
        to_scval(&f.env, f.xlm.clone()),
        to_scval(&f.env, in_amount),
        to_scval(&f.env, min_out),
    ];
    let root = contract_fn(&f.router, "swap_chained", args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.swap_rule_id,
        1,
        root,
    )]);
    assert!(router
        .try_swap_chained(&f.account, &chain, &f.xlm, &in_amount, &min_out)
        .is_err());
    assert_eq!(policy.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);

    // Due, but min_out is below the floor: the policy rejects and does not advance.
    f.env.ledger().set_timestamp(NOW + 60);
    let args = std::vec![
        to_scval(&f.env, f.account.clone()),
        to_scval(&f.env, chain.clone()),
        to_scval(&f.env, f.xlm.clone()),
        to_scval(&f.env, in_amount),
        to_scval(&f.env, min_out),
    ];
    let root = contract_fn(&f.router, "swap_chained", args);
    f.env.set_auths(&[oz_auth_entry(
        &f.env,
        &f.account,
        f.swap_rule_id,
        2,
        root,
    )]);
    assert!(router
        .try_swap_chained(&f.account, &chain, &f.xlm, &in_amount, &min_out)
        .is_err());
    assert_eq!(policy.get_rule().unwrap().remaining_in, 30 * XLM_UNIT);
}

#[test]
fn completed_rule_fee_remains_claimable_and_rule_can_be_replaced() {
    let f = setup_with_fee(200, 300, 25);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let new_fee_to = Address::generate(&f.env);

    // Budget equals one run, so the first swap completes the rule.
    create_dca(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM_UNIT,
        10 * XLM_UNIT,
        60,
        100,
        0,
    );
    f.env.ledger().set_timestamp(NOW + 60);
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 10_000_000);
    assert_eq!(client.get_rule().unwrap().status, RuleStatus::Completed);

    // A partial fee claim works once, even after the rule completed.
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 10_000),
        Ok(())
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 15_000),
        Err(Error::FeeNotAvailable)
    );

    // A completed rule can be replaced, and the new rule stores the new recipient.
    create_dca_to(
        &f,
        &f.xlm,
        &f.quote,
        10 * XLM_UNIT,
        10 * XLM_UNIT,
        60,
        100,
        0,
        &new_fee_to,
    );
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.status, RuleStatus::Active);
    assert_eq!(rule.keeper_fee_to, new_fee_to);
}

#[test]
fn next_run_replaces_unclaimed_fee_allowance() {
    let f = setup_with_fee(200, 300, 25);
    default_rule(&f);
    let chain = chain_xdr(&f.env, &f.xlm, &f.quote);
    let oracle = MockOracleClient::new(&f.env, &f.oracle);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);

    f.env.ledger().set_timestamp(NOW + 60);
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 10_000_000);
    // Do not claim the 25_000 fee. The next run is at a doubled price.
    f.env.ledger().set_timestamp(NOW + 120);
    oracle.set_price(&(2 * XLM_PRICE_RAW), &(NOW + 120));
    enforce_ok(&f, &chain, 10 * XLM_UNIT, 20_000_000);
    assert_eq!(client.get_rule().unwrap().remaining_in, 10 * XLM_UNIT);

    // New cap is 25 bps of 20_000_000 = 50_000, above the old 25_000.
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 50_001),
        Err(Error::FeeAboveCap)
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 30_000),
        Ok(())
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 1),
        Err(Error::FeeNotAvailable)
    );
}

#[test]
fn failed_swap_with_fee_leaves_no_pending_fee() {
    let f = setup_with_fee(200, 300, 25);
    default_rule(&f);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    let wrong_last = chain_xdr(&f.env, &f.quote, &f.xlm);
    f.env.ledger().set_timestamp(NOW + 60);

    let result = enforce(
        &f,
        &f.account,
        &f.router,
        "swap_chained",
        &wrong_last,
        10 * XLM_UNIT,
        10_000_000,
    );
    assert_eq!(result, Err(Error::InvalidSwapChain));
    let rule = client.get_rule().unwrap();
    assert_eq!(rule.remaining_in, 30 * XLM_UNIT);
    assert_eq!(rule.next_run_at, NOW + 60);
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 25_000),
        Err(Error::FeeNotAvailable)
    );
}

#[test]
fn buy_side_fee_cap_uses_output_token_and_floor() {
    let f = setup_with_fee(200, 300, 100); // 1% fee
    create_dca(
        &f,
        &f.quote,
        &f.xlm,
        XLM_UNIT,
        2 * XLM_UNIT,
        60,
        100,
        0,
    );
    let chain = chain_xdr(&f.env, &f.quote, &f.xlm);
    let client = SmartAccountDcaPolicyClient::new(&f.env, &f.policy_id);
    f.env.ledger().set_timestamp(NOW + 60);

    // 1 USDC at 0.10 = 10 XLM = 100_000_000 raw; floor 99_000_000.
    // min_out 100_000_000 gives a 1_000_000 fee cap and a 99_000_000 net.
    enforce_ok_for_token(&f, &f.quote, &chain, XLM_UNIT, 100_000_000);
    assert_eq!(
        enforce_fee(&f, &f.account, &f.quote, &f.fee_to, 1_000_000),
        Err(Error::InvalidFeeToken)
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.xlm, &f.fee_to, 1_000_001),
        Err(Error::FeeAboveCap)
    );
    assert_eq!(
        enforce_fee(&f, &f.account, &f.xlm, &f.fee_to, 1_000_000),
        Ok(())
    );
    assert_eq!(client.get_rule().unwrap().remaining_in, XLM_UNIT);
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
