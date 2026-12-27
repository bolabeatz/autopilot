use crate::{Error, Factory, FactoryClient};
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{Address, BytesN, Env, IntoVal, Val, Vec};

struct Pinned {
    quote: Address,
    router: Address,
    oracle: Address,
}

fn setup() -> (Env, Address, FactoryClient<'static>, Address, Pinned) {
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
            &25u32,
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
