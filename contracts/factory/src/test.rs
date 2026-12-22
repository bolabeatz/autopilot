use crate::{Error, Factory, FactoryClient};
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{Address, BytesN, Env, IntoVal, Val, Vec};

fn setup() -> (Env, Address, FactoryClient<'static>, Address) {
    let env = Env::default();
    let admin = Address::generate(&env);
    // A real wasm hash is not needed for constructor and validation tests.
    let wasm_hash = BytesN::from_array(&env, &[9u8; 32]);
    let factory_id = env.register(Factory, (&wasm_hash,));
    let client = FactoryClient::new(&env, &factory_id);
    (env, admin, client, factory_id)
}

#[test]
fn constructor_stores_wasm_hash() {
    let (env, _admin, client, _id) = setup();
    let expected = BytesN::from_array(&env, &[9u8; 32]);
    assert_eq!(client.vault_wasm_hash(), expected);
    assert_eq!(client.next_salt(), 0);
}

#[test]
fn create_vault_rejects_slippage_above_cap() {
    let (env, owner, client, factory_id) = setup();
    let quote = Address::generate(&env);
    let router = Address::generate(&env);
    let oracle = Address::generate(&env);

    let args: Vec<Val> = (
        owner.clone(),
        quote.clone(),
        router.clone(),
        oracle.clone(),
        201u32,
        300u64,
    )
        .into_val(&env);
    env.mock_auths(&[MockAuth {
        address: &owner,
        invoke: &MockAuthInvoke {
            contract: &factory_id,
            fn_name: "create_vault",
            args,
            sub_invokes: &[],
        },
    }]);

    let result = client.try_create_vault(&owner, &quote, &router, &oracle, &201, &300);
    assert_eq!(result, Err(Ok(Error::InvalidSlippage)));
    assert_eq!(client.next_salt(), 0);
}

#[test]
fn create_vault_requires_owner_auth() {
    let (env, owner, client, _id) = setup();
    let quote = Address::generate(&env);
    let router = Address::generate(&env);
    let oracle = Address::generate(&env);

    env.mock_auths(&[]);
    let result = client.try_create_vault(&owner, &quote, &router, &oracle, &100, &300);
    assert!(result.is_err());
    assert_eq!(client.next_salt(), 0);
}
