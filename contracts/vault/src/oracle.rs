use crate::errors::Error;
use crate::math;
use crate::types::TIME_FUTURE_TOLERANCE;
use soroban_sdk::{contracttype, vec, Address, Env, IntoVal, Symbol};

/// Reflector SEP-40 asset key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// Reflector SEP-40 price data.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// Read the XLM price from a Reflector feed and normalize it to 7 decimals.
/// The external feed prices XLM in USD; TUSDC is treated as pegged to 1 USD.
/// Returns `(price7, updated_at)`.
pub fn read_price_7(env: &Env, feed: &Address) -> Result<(i128, u64), Error> {
    let decimals: u32 = env.invoke_contract(feed, &Symbol::new(env, "decimals"), vec![env]);
    let asset = Asset::Other(Symbol::new(env, "XLM"));
    let args = vec![env, asset.into_val(env)];
    let price_data: Option<PriceData> =
        env.invoke_contract(feed, &Symbol::new(env, "lastprice"), args);
    let data = price_data.ok_or(Error::StaleOracle)?;
    if data.price <= 0 {
        return Err(Error::InvalidAmount);
    }
    let price7 = math::normalize_price(data.price, decimals)?;
    if price7 <= 0 {
        return Err(Error::InvalidAmount);
    }
    Ok((price7, data.timestamp))
}

/// Reject an oracle timestamp that is too old or too far in the future.
pub fn ensure_fresh(now: u64, updated_at: u64, max_age_secs: u64) -> Result<(), Error> {
    if updated_at > now.saturating_add(TIME_FUTURE_TOLERANCE) {
        return Err(Error::StaleOracle);
    }
    if now > updated_at && now - updated_at > max_age_secs {
        return Err(Error::StaleOracle);
    }
    Ok(())
}
