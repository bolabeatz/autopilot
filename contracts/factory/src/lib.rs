#![no_std]

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN,
    ContractExecutable, Env,
};

const MAX_SLIPPAGE_BPS: u32 = 200;
const TTL_EXTEND_TO_LEDGERS: u32 = 518_400;
const TTL_THRESHOLD_LEDGERS: u32 = 120_960;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidSlippage = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    VaultWasmHash,
    NextSalt,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultCreated {
    #[topic]
    pub owner: Address,
    pub vault: Address,
}

#[contract]
pub struct Factory;

#[contractimpl]
impl Factory {
    pub fn __constructor(env: Env, vault_wasm_hash: BytesN<32>) {
        env.storage()
            .instance()
            .set(&DataKey::VaultWasmHash, &vault_wasm_hash);
        env.storage().instance().set(&DataKey::NextSalt, &0u64);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
    }

    /// Deploy one Vault for `owner` and emit `vault_created`.
    pub fn create_vault(
        env: Env,
        owner: Address,
        quote_asset: Address,
        router: Address,
        oracle: Address,
        max_slippage_bps: u32,
        max_oracle_age_secs: u64,
    ) -> Result<Address, Error> {
        owner.require_auth();
        if max_slippage_bps > MAX_SLIPPAGE_BPS {
            return Err(Error::InvalidSlippage);
        }
        let wasm_hash: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::VaultWasmHash)
            .expect("wasm hash not set");
        let salt_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextSalt)
            .unwrap_or(0);

        let mut salt_bytes = [0u8; 32];
        salt_bytes[24..].copy_from_slice(&salt_id.to_be_bytes());
        let salt = BytesN::from_array(&env, &salt_bytes);

        let vault = env.deployer().with_current_contract(salt).deploy_contract(
            ContractExecutable::Wasm(wasm_hash),
            (
                owner.clone(),
                quote_asset,
                router,
                oracle,
                max_slippage_bps,
                max_oracle_age_secs,
            ),
        );

        env.storage()
            .instance()
            .set(&DataKey::NextSalt, &(salt_id + 1));
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);

        VaultCreated {
            owner,
            vault: vault.clone(),
        }
        .publish(&env);
        Ok(vault)
    }

    pub fn vault_wasm_hash(env: Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&DataKey::VaultWasmHash)
            .expect("wasm hash not set")
    }

    pub fn next_salt(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextSalt).unwrap_or(0)
    }
}
