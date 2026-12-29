#![no_std]

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractimpl, contracttype, vec, Address, BytesN, Env, I256, IntoVal, Symbol,
};

/// The price returned by `lastprice` has 7 decimals (USD per 1 XLM).
pub const ORACLE_DECIMALS: u32 = 7;
/// The primary Reflector feed reading older than this is stale and rejected.
pub const MAX_ORACLE_AGE_SECS: u64 = 300;
/// The fallback Chainlink round may be at most 6 hours old. Chainlink testnet
/// updates XLM/USD on a 0.5% deviation or at most every 24 h; this bound is
/// tighter than that heartbeat. The fallback is only used when the primary is
/// stale or missing.
pub const MAX_FALLBACK_AGE_SECS: u64 = 21_600;
/// A feed timestamp more than this many seconds in the future is rejected.
pub const MAX_FUTURE_TOLERANCE_SECS: u64 = 30;
/// When both feeds are fresh, they must agree within this deviation (500 bps = 5%).
pub const MAX_DEVIATION_BPS: u32 = 500;
/// Highest decimals accepted from the primary SEP-40 feed.
const MAX_PRIMARY_DECIMALS: u32 = 24;
/// Chainlink XLM/USD round is read with 8 decimals (the feed rejects 7).
const CHAINLINK_DECIMALS: u32 = 8;
const TTL_EXTEND_TO_LEDGERS: u32 = 518_400;
const TTL_THRESHOLD_LEDGERS: u32 = 120_960;

/// SEP-40 asset key (matches Reflector's enum layout).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price data, already normalized to 7 decimals by this contract.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// Chainlink Data Feeds round (Stellar proxy `latest_round` return type).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub answer: I256,
    pub round_id: u64,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sources {
    pub primary: Address,
    pub fallback: Address,
    pub fallback_data_id: BytesN<32>,
}

#[contracttype]
enum DataKey {
    Sources,
}

/// Price oracle for the Autopilot vault.
///
/// Primary: Reflector external XLM/USD SEP-40 feed. Fallback: Chainlink
/// XLM/USD Data Feeds proxy (selected by the 32-byte `data_id`). The contract
/// reports 7 decimals through the SEP-40 `decimals` and `lastprice` calls, so
/// the vault treats it as its one pinned oracle. Fail closed: `None` when no
/// feed is fresh, or when both are fresh and disagree by more than 5%.
///
/// The returned timestamp is the primary feed timestamp when primary is used
/// (the vault rechecks that age itself), and the current ledger time when the
/// fallback is used (the fallback age is checked inside this contract).
#[contract]
pub struct AutopilotOracle;

#[contractimpl]
impl AutopilotOracle {
    pub fn __constructor(
        env: Env,
        primary: Address,
        fallback: Address,
        fallback_data_id: BytesN<32>,
    ) {
        env.storage().instance().set(
            &DataKey::Sources,
            &Sources {
                primary,
                fallback,
                fallback_data_id,
            },
        );
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
    }

    pub fn sources(env: Env) -> Sources {
        env.storage()
            .instance()
            .get(&DataKey::Sources)
            .expect("sources not set")
    }

    pub fn decimals(_env: Env) -> u32 {
        ORACLE_DECIMALS
    }

    /// XLM in USD, 7 decimals. Only `Asset::Other("XLM")` is supported.
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let xlm = Symbol::new(&env, "XLM");
        match &asset {
            Asset::Other(sym) if *sym == xlm => {}
            _ => return None,
        }
        let sources: Sources = env.storage().instance().get(&DataKey::Sources)?;
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
        let now = env.ledger().timestamp();
        let primary = read_primary(&env, &sources.primary, &asset).filter(|(price, timestamp)| {
            *price > 0 && fresh(now, *timestamp, MAX_ORACLE_AGE_SECS)
        });
        let fallback = read_fallback(&env, &sources.fallback, &sources.fallback_data_id).filter(
            |(price, timestamp)| *price > 0 && fresh(now, *timestamp, MAX_FALLBACK_AGE_SECS),
        );
        match (primary, fallback) {
            (Some((primary_price, primary_at)), Some((fallback_price, _))) => {
                if !agree(primary_price, fallback_price) {
                    return None;
                }
                Some(PriceData {
                    price: primary_price,
                    timestamp: primary_at,
                })
            }
            (Some((price, timestamp)), None) => Some(PriceData { price, timestamp }),
            (None, Some((price, _))) => Some(PriceData {
                price,
                timestamp: now,
            }),
            (None, None) => None,
        }
    }
}

/// Fresh: not older than `max_age_secs` and not more than
/// MAX_FUTURE_TOLERANCE_SECS in the future.
fn fresh(now: u64, timestamp: u64, max_age_secs: u64) -> bool {
    if timestamp > now.saturating_add(MAX_FUTURE_TOLERANCE_SECS) {
        return false;
    }
    if now > timestamp && now - timestamp > max_age_secs {
        return false;
    }
    true
}

/// True when `fallback` is within MAX_DEVIATION_BPS of `primary`.
fn agree(primary: i128, fallback: i128) -> bool {
    let diff = if primary >= fallback {
        primary - fallback
    } else {
        fallback - primary
    };
    diff.saturating_mul(10_000) <= primary.saturating_mul(MAX_DEVIATION_BPS as i128)
}

fn pow10(exp: u32) -> Option<i128> {
    let mut out: i128 = 1;
    let mut i: u32 = 0;
    while i < exp {
        out = out.checked_mul(10)?;
        i += 1;
    }
    Some(out)
}

/// Reflector SEP-40: `decimals()` then `lastprice(asset)`. Normalizes to 7 decimals.
fn read_primary(env: &Env, feed: &Address, asset: &Asset) -> Option<(i128, u64)> {
    let decimals = match env.try_invoke_contract::<u32, soroban_sdk::Error>(
        feed,
        &Symbol::new(env, "decimals"),
        vec![env],
    ) {
        Ok(Ok(d)) => d,
        _ => return None,
    };
    if decimals < ORACLE_DECIMALS || decimals > MAX_PRIMARY_DECIMALS {
        return None;
    }
    let args = vec![env, asset.clone().into_val(env)];
    let data = match env.try_invoke_contract::<Option<PriceData>, soroban_sdk::Error>(
        feed,
        &Symbol::new(env, "lastprice"),
        args,
    ) {
        Ok(Ok(Some(d))) => d,
        _ => return None,
    };
    if data.price <= 0 {
        return None;
    }
    let divider = pow10(decimals - ORACLE_DECIMALS)?;
    let price7 = data.price / divider;
    if price7 <= 0 {
        return None;
    }
    Some((price7, data.timestamp))
}

/// Chainlink Data Feeds proxy: `latest_round(data_id, decimals)`. The XLM/USD
/// feed has a minimum of 8 decimals, so the round is read at 8 decimals and
/// truncated to 7 here.
fn read_fallback(env: &Env, proxy: &Address, data_id: &BytesN<32>) -> Option<(i128, u64)> {
    let args = vec![
        env,
        data_id.clone().into_val(env),
        CHAINLINK_DECIMALS.into_val(env),
    ];
    let round = match env.try_invoke_contract::<Round, soroban_sdk::Error>(
        proxy,
        &Symbol::new(env, "latest_round"),
        args,
    ) {
        Ok(Ok(r)) => r,
        _ => return None,
    };
    let answer8 = round.answer.to_i128()?;
    if answer8 <= 0 {
        return None;
    }
    let price7 = answer8 / 10;
    if price7 <= 0 {
        return None;
    }
    Some((price7, round.timestamp))
}
