use crate::{Error, Factory, FactoryClient};
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{Address, BytesN, Env, IntoVal, Val, Vec};

struct Pinned {
    quote: Address,
    router: Address,
    oracle: Address,
}

fn setup() -> (Env, Address, FactoryClient<'static>, Address, Pinned) {
    setup_with_fee(25)
}

fn setup_with_fee(keeper_fee_bps: u32) -> (Env, Address, FactoryClient<'static>, Address, Pinned) {
    let env = Env::default();
    let admin = Address::generate(&env);
    // A real wasm hash is not needed for constructor and validation tests.
    let wasm_hash = BytesN::from_array(&env, &[9u8; 32]);
    let pinned = Pinned {
        quote: Address::generate(&env),
        router: Address::generate(&env),
        oracle: Address::generate(&env),
    };
    let factory_id = env.register(
        Factory,
        (
            &wasm_hash,
            &pinned.quote,
            &pinned.router,
            &pinned.oracle,
            &keeper_fee_bps,
        ),
    );
    let client = FactoryClient::new(&env, &factory_id);
    (env, admin, client, factory_id, pinned)
}

#[test]
fn constructor_stores_wasm_hash_and_pinned_config() {
    let (env, _admin, client, _id, pinned) = setup();
    let expected = BytesN::from_array(&env, &[9u8; 32]);
    assert_eq!(client.vault_wasm_hash(), expected);
    assert_eq!(client.quote_asset(), pinned.quote);
    assert_eq!(client.router(), pinned.router);
    assert_eq!(client.oracle(), pinned.oracle);
    assert_eq!(client.keeper_fee_bps(), 25);
    assert_eq!(client.next_salt(), 0);
}

#[test]
fn create_vault_rejects_slippage_above_cap() {
    let (env, owner, client, factory_id, _pinned) = setup();

    let args: Vec<Val> = (owner.clone(), 201u32, 300u64).into_val(&env);
    env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &factory_id,
            fn_name: "create_vault",
            args,
            sub_invokes: &[],
        },
    }]);

    let result = client.try_create_vault(&owner, &201, &300);
    assert_eq!(result, Err(Ok(Error::InvalidSlippage)));
    assert_eq!(client.next_salt(), 0);
}

#[test]
fn create_vault_rejects_oracle_age_outside_bounds() {
    let (_env, owner, client, _factory_id, _pinned) = setup();
    let client = client.mock_all_auths();

    // Zero and anything above 300 s are rejected before a vault is deployed.
    let result = client.try_create_vault(&owner, &100, &0);
    assert_eq!(result, Err(Ok(Error::InvalidOracleAge)));
    let result = client.try_create_vault(&owner, &100, &301);
    assert_eq!(result, Err(Ok(Error::InvalidOracleAge)));
    assert_eq!(client.next_salt(), 0);
}

#[test]
fn create_vault_requires_owner_auth() {
    let (env, owner, client, _id, _pinned) = setup();

    env.mock_auths(&[]);
    let result = client.try_create_vault(&owner, &100, &300);
    assert!(result.is_err());
    assert_eq!(client.next_salt(), 0);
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

#[test]
fn constructor_accepts_fee_at_bounds_and_stores_it() {
    for fee in [0u32, 1, 25, 100] {
        let (_env, _admin, client, _id, _pinned) = setup_with_fee(fee);
        assert_eq!(client.keeper_fee_bps(), fee);
    }
}

#[test]
#[should_panic(expected = "keeper fee above cap")]
fn constructor_rejects_fee_above_cap() {
    let _ = setup_with_fee(101);
}

#[test]
fn fuzz_create_vault_rejects_invalid_inputs_without_consuming_salt() {
    let (_env, owner, client, _factory_id, pinned) = setup();
    let client = client.mock_all_auths();
    let mut rng = Lcg::new(0xFAC7);
    for _ in 0..100 {
        let bad_slip = rng.range(201, 10_000) as u32;
        let result = client.try_create_vault(&owner, &bad_slip, &300);
        assert_eq!(result, Err(Ok(Error::InvalidSlippage)));
        assert_eq!(client.next_salt(), 0);

        let bad_age = if rng.range(0, 1) == 0 {
            0
        } else {
            rng.range(301, 10_000)
        };
        let result = client.try_create_vault(&owner, &100, &bad_age);
        assert_eq!(result, Err(Ok(Error::InvalidOracleAge)));
        assert_eq!(client.next_salt(), 0);

        // Pinned config never changes on failed calls.
        assert_eq!(client.quote_asset(), pinned.quote);
        assert_eq!(client.router(), pinned.router);
        assert_eq!(client.oracle(), pinned.oracle);
        assert_eq!(client.keeper_fee_bps(), 25);
        assert_eq!(client.vault_wasm_hash(), BytesN::from_array(&_env, &[9u8; 32]));
    }
}
