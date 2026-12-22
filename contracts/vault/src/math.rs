use crate::errors::Error;
use crate::types::{MAX_SLIPPAGE_BPS, ORACLE_DECIMALS};

const BPS_DENOM: i128 = 10_000;

fn pow10(exp: u32) -> Result<i128, Error> {
    if exp > 38 {
        return Err(Error::MathOverflow);
    }
    10i128.checked_pow(exp).ok_or(Error::MathOverflow)
}

/// Convert a raw oracle price to 7 decimals, rounding down.
pub fn normalize_price(raw_price: i128, decimals: u32) -> Result<i128, Error> {
    if raw_price <= 0 {
        return Err(Error::InvalidAmount);
    }
    if decimals >= ORACLE_DECIMALS {
        let factor = pow10(decimals - ORACLE_DECIMALS)?;
        raw_price.checked_div(factor).ok_or(Error::MathOverflow)
    } else {
        let factor = pow10(ORACLE_DECIMALS - decimals)?;
        raw_price.checked_mul(factor).ok_or(Error::MathOverflow)
    }
}

/// Expected output at the oracle price, before slippage. Rounds down.
/// Sell XLM: amount_in * price7 / 1e7.
/// Buy XLM: amount_in * 1e7 / price7.
pub fn expected_out(amount_in: i128, price7: i128, sell_xlm: bool) -> Result<i128, Error> {
    if amount_in <= 0 || price7 <= 0 {
        return Err(Error::InvalidAmount);
    }
    let one = pow10(ORACLE_DECIMALS)?;
    if sell_xlm {
        amount_in
            .checked_mul(price7)
            .ok_or(Error::MathOverflow)?
            .checked_div(one)
            .ok_or(Error::MathOverflow)
    } else {
        amount_in
            .checked_mul(one)
            .ok_or(Error::MathOverflow)?
            .checked_div(price7)
            .ok_or(Error::MathOverflow)
    }
}

/// Apply slippage and round the floor down.
pub fn apply_slippage_down(expected: i128, slippage_bps: u32) -> Result<i128, Error> {
    if slippage_bps > MAX_SLIPPAGE_BPS {
        return Err(Error::InvalidSlippage);
    }
    let keep = BPS_DENOM - slippage_bps as i128;
    expected
        .checked_mul(keep)
        .ok_or(Error::MathOverflow)?
        .checked_div(BPS_DENOM)
        .ok_or(Error::MathOverflow)
}

/// Lowest acceptable `token_out` for an order run, from the oracle price.
pub fn oracle_floor(
    amount_in: i128,
    price7: i128,
    sell_xlm: bool,
    slippage_bps: u32,
) -> Result<i128, Error> {
    let expected = expected_out(amount_in, price7, sell_xlm)?;
    apply_slippage_down(expected, slippage_bps)
}
