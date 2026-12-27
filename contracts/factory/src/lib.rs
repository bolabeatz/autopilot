#![no_std]

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN,
    ContractExecutable, Env,
};

const MAX_SLIPPAGE_BPS: u32 = 200;
const MAX_KEEPER_FEE_BPS: u32 = 100;
const MAX_ORACLE_AGE_SECS: u64 = 300;
const TTL_EXTEND_TO_LEDGERS: u32 = 518_400;
const TTL_THRESHOLD_LEDGERS: u32 = 120_960;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidSlippage = 1,
    InvalidOracleAge = 2,
    InvalidKeeperFee = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    VaultWasmHash,
    NextSalt,
    QuoteAsset,
    Router,
    Oracle,
    KeeperFeeBps,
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
    /// Pin the vault wasm hash and the one quote asset, router and oracle that
    /// every vault from this factory must use. A vault created here cannot pick
    /// its own venue or price feed. The keeper fee share is also pinned here.
    pub fn __constructor(
        env: Env,
        vault_wasm_hash: BytesN<32>,
        quote_asset: Address,
        router: Address,
        oracle: Address,
        keeper_fee_bps: u32,
    ) {
        if keeper_fee_bps > MAX_KEEPER_FEE_BPS {
            panic!("keeper fee above cap");
        }
        env.storage()
            .instance()
            .set(&DataKey::VaultWasmHash, &vault_wasm_hash);
        env.storage().instance().set(&DataKey::QuoteAsset, &quote_asset);
        env.storage().instance().set(&DataKey::Router, &router);
        env.storage().instance().set(&DataKey::Oracle, &oracle);
        env.storage().instance().set(&DataKey::KeeperFeeBps, &keeper_fee_bps);
        env.storage().instance().set(&DataKey::NextSalt, &0u64);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
    }

    /// Deploy one Vault for `owner` with the pinned venue config and emit `vault_created`.
    pub fn create_vault(
        env: Env,
        owner: Address,
        max_slippage_bps: u32,
        max_oracle_age_secs: u64,
    ) -> Result<Address, Error> {
        owner.require_auth();
        if max_slippage_bps > MAX_SLIPPAGE_BPS {
            return Err(Error::InvalidSlippage);
        }
        if max_oracle_age_secs == 0 || max_oracle_age_secs > MAX_ORACLE_AGE_SECS {
            return Err(Error::InvalidOracleAge);
        }
        let wasm_hash: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::VaultWasmHash)
            .expect("wasm hash not set");
        let quote_asset: Address = env
            .storage()
            .instance()
            .get(&DataKey::QuoteAsset)
            .expect("quote asset not set");
        let router: Address = env
            .storage()
            .instance()
            .get(&DataKey::Router)
            .expect("router not set");
        let oracle: Address = env
            .storage()
            .instance()
            .get(&DataKey::Oracle)
            .expect("oracle not set");
        let keeper_fee_bps: u32 = env
            .storage()
            .instance()
            .get(&DataKey::KeeperFeeBps)
            .expect("keeper fee not set");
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
                keeper_fee_bps,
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

    pub fn quote_asset(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::QuoteAsset)
            .expect("quote asset not set")
    }

    pub fn router(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Router)
            .expect("router not set")
    }

    pub fn oracle(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Oracle)
            .expect("oracle not set")
    }

    pub fn keeper_fee_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::KeeperFeeBps)
            .expect("keeper fee not set")
    }

    pub fn next_salt(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextSalt).unwrap_or(0)
    }
}
