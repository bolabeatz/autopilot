use super::*;
use soroban_sdk::{
    contract, contracterror, contractimpl, testutils::Address as _, testutils::Ledger, Address, Env,
    I256, Symbol,
};

#[contracttype]
enum MockKey {
    PrimaryPrice,
    PrimaryDecimals,
    PrimaryTimestamp,
    FallbackPrice,
    FallbackTimestamp,
}

#[contract]
pub struct MockPrimary;

#[contractimpl]
impl MockPrimary {
    pub fn set(env: Env, price: i128, decimals: u32, timestamp: u64) {
        env.storage().instance().set(&MockKey::PrimaryPrice, &price);
        env.storage().instance().set(&MockKey::PrimaryDecimals, &decimals);
        env.storage().instance().set(&MockKey::PrimaryTimestamp, &timestamp);
    }

    pub fn clear(env: Env) {
        env.storage().instance().remove(&MockKey::PrimaryPrice);
        env.storage().instance().remove(&MockKey::PrimaryTimestamp);
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&MockKey::PrimaryDecimals)
            .unwrap_or(14)
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let xlm = Symbol::new(&env, "XLM");
        match &asset {
            Asset::Other(sym) if *sym == xlm => {}
            _ => return None,
        }
        let price: i128 = env.storage().instance().get(&MockKey::PrimaryPrice)?;
        let timestamp: u64 = env.storage().instance().get(&MockKey::PrimaryTimestamp)?;
        Some(PriceData { price, timestamp })
    }
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MockError {
    NoData = 1,
}

#[contract]
pub struct MockFallback;

#[contractimpl]
impl MockFallback {
    pub fn set(env: Env, price7: i128, timestamp: u64) {
        env.storage().instance().set(&MockKey::FallbackPrice, &price7);
        env.storage().instance().set(&MockKey::FallbackTimestamp, &timestamp);
    }

    pub fn clear(env: Env) {
        env.storage().instance().remove(&MockKey::FallbackPrice);
        env.storage().instance().remove(&MockKey::FallbackTimestamp);
    }

    pub fn latest_round(
        env: Env,
        _data_id: BytesN<32>,
        decimals: u32,
    ) -> Result<Round, MockError> {
        if decimals != CHAINLINK_DECIMALS {
            return Err(MockError::NoData);
        }
        let price7: i128 = env
            .storage()
            .instance()
            .get(&MockKey::FallbackPrice)
            .ok_or(MockError::NoData)?;
        let timestamp: u64 = env
            .storage()
            .instance()
            .get(&MockKey::FallbackTimestamp)
            .ok_or(MockError::NoData)?;
        Ok(Round {
            answer: I256::from_i128(&env, price7 * 10),
            round_id: 7,
            timestamp,
        })
    }
}

const NOW: u64 = 1_000_000;

struct Fixture {
    env: Env,
    oracle: AutopilotOracleClient<'static>,
    primary: MockPrimaryClient<'static>,
    fallback: MockFallbackClient<'static>,
}

fn fixture() -> Fixture {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let primary = env.register(MockPrimary, ());
    let fallback = env.register(MockFallback, ());
    let data_id = BytesN::from_array(&env, &[0x01u8; 32]);
    let oracle = env.register(AutopilotOracle, (primary.clone(), fallback.clone(), data_id));
    Fixture {
        oracle: AutopilotOracleClient::new(&env, &oracle),
        primary: MockPrimaryClient::new(&env, &primary),
        fallback: MockFallbackClient::new(&env, &fallback),
        env,
    }
}

fn xlm(env: &Env) -> Asset {
    Asset::Other(Symbol::new(env, "XLM"))
}

#[test]
fn reports_seven_decimals() {
    let f = fixture();
    assert_eq!(f.oracle.decimals(), 7);
}

#[test]
fn uses_primary_when_fresh_and_normalizes_to_7_decimals() {
    let f = fixture();
    f.primary.set(&11_206_335_067_292, &14, &(NOW - 40));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_120_633);
    assert_eq!(quote.timestamp, NOW - 40);
}

#[test]
fn accepts_primary_that_already_has_7_decimals() {
    let f = fixture();
    f.primary.set(&1_120_000, &7, &(NOW - 5));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_120_000);
    assert_eq!(quote.timestamp, NOW - 5);
}

#[test]
fn uses_fallback_when_primary_is_stale() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 301));
    f.fallback.set(&1_121_000, &(NOW - 30));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_121_000);
    // Fallback readings are validated here; the vault sees the ledger time.
    assert_eq!(quote.timestamp, NOW);
}

#[test]
fn uses_fallback_that_is_up_to_6_hours_old_when_primary_is_stale() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 301));
    f.fallback.set(&1_120_290, &(NOW - 21_600));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_120_290);
    assert_eq!(quote.timestamp, NOW);
}

#[test]
fn ignores_fallback_older_than_6_hours() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 301));
    f.fallback.set(&1_120_290, &(NOW - 21_601));
    assert_eq!(f.oracle.lastprice(&xlm(&f.env)), None);
}

#[test]
fn stale_primary_does_not_block_fresh_fallback_even_if_they_differ() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 301));
    f.fallback.set(&1_300_000, &(NOW - 60));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_300_000);
    assert_eq!(quote.timestamp, NOW);
}

#[test]
fn uses_fallback_when_primary_is_missing_or_errors() {
    let f = fixture();
    f.primary.clear();
    f.fallback.set(&1_121_000, &(NOW - 10));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_121_000);
    assert_eq!(quote.timestamp, NOW);
}

#[test]
fn uses_primary_when_fallback_is_missing() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 10));
    f.fallback.clear();
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_120_000);
}

#[test]
fn returns_none_when_both_feeds_are_stale() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 301));
    f.fallback.set(&1_120_000, &(NOW - 21_601));
    assert_eq!(f.oracle.lastprice(&xlm(&f.env)), None);
}

#[test]
fn returns_none_when_both_feeds_are_missing() {
    let f = fixture();
    assert_eq!(f.oracle.lastprice(&xlm(&f.env)), None);
}

#[test]
fn rejects_primary_more_than_30_seconds_in_the_future() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW + 31));
    f.fallback.set(&1_121_000, &(NOW - 10));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_121_000);
    assert_eq!(quote.timestamp, NOW);
}

#[test]
fn accepts_primary_29_seconds_in_the_future() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW + 29));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_120_000);
}

#[test]
fn rejects_fallback_more_than_30_seconds_in_the_future() {
    let f = fixture();
    f.fallback.set(&1_120_000, &(NOW + 31));
    assert_eq!(f.oracle.lastprice(&xlm(&f.env)), None);
}

#[test]
fn both_fresh_within_5_percent_returns_primary() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 60));
    // 5% above primary: still accepted.
    f.fallback.set(&1_176_000, &(NOW - 20));
    let quote = f.oracle.lastprice(&xlm(&f.env)).unwrap();
    assert_eq!(quote.price, 1_120_000);
    assert_eq!(quote.timestamp, NOW - 60);
}

#[test]
fn both_fresh_more_than_5_percent_apart_fails_closed() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 60));
    f.fallback.set(&1_176_001, &(NOW - 20));
    assert_eq!(f.oracle.lastprice(&xlm(&f.env)), None);
}

#[test]
fn both_fresh_more_than_5_percent_apart_below_fails_closed() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 60));
    f.fallback.set(&1_063_999, &(NOW - 20));
    assert_eq!(f.oracle.lastprice(&xlm(&f.env)), None);
}

#[test]
fn rejects_other_assets() {
    let f = fixture();
    f.primary.set(&11_200_000_000_000, &14, &(NOW - 10));
    assert_eq!(
        f.oracle.lastprice(&Asset::Other(Symbol::new(&f.env, "BTC"))),
        None
    );
    assert_eq!(
        f.oracle.lastprice(&Asset::Stellar(Address::generate(&f.env))),
        None
    );
}

#[test]
fn sources_are_pinned() {
    let f = fixture();
    let primary = f.env.register(MockPrimary, ());
    let fallback = f.env.register(MockFallback, ());
    let data_id = BytesN::from_array(&f.env, &[0x01u8; 32]);
    let oracle = f.env.register(AutopilotOracle, (primary.clone(), fallback.clone(), data_id.clone()));
    let client = AutopilotOracleClient::new(&f.env, &oracle);
    let sources = client.sources();
    assert_eq!(sources.primary, primary);
    assert_eq!(sources.fallback, fallback);
    assert_eq!(sources.fallback_data_id, data_id);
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

fn pow10_i128(exp: u32) -> i128 {
    let mut out: i128 = 1;
    let mut i = 0;
    while i < exp {
        out *= 10;
        i += 1;
    }
    out
}

/// Random feeds: `lastprice` must match the freshness and 5% agreement rules
/// exactly, and must never return a non-positive price.
#[test]
fn fuzz_lastprice_matches_freshness_and_agreement_rules() {
    let f = fixture();
    let mut rng = Lcg::new(0x0AC1E5);
    for _ in 0..2_000 {
        let primary_present = rng.range(0, 9) != 0;
        let bad_decimals = rng.range(0, 19) == 0;
        let p_decimals = if bad_decimals {
            30
        } else {
            rng.range(7, 14) as u32
        };
        let p_price7 = rng.range(1, 5_000_000) as i128;
        let p_raw = if rng.range(0, 19) == 0 {
            0
        } else if bad_decimals {
            p_price7
        } else {
            p_price7 * pow10_i128(p_decimals - 7)
        };
        let p_ts = (NOW as i64 + rng.range(0, 26_000) as i64 - 25_000) as u64;
        if primary_present {
            f.primary.set(&p_raw, &p_decimals, &p_ts);
        } else {
            f.primary.clear();
        }

        let fallback_present = rng.range(0, 9) != 0;
        let f_price7 = rng.range(1, 5_000_000) as i128;
        let f_ts = (NOW as i64 + rng.range(0, 25_000) as i64 - 24_000) as u64;
        if fallback_present {
            f.fallback.set(&f_price7, &f_ts);
        } else {
            f.fallback.clear();
        }

        let p_norm = if p_decimals >= 7 && p_decimals <= 24 {
            p_raw / pow10_i128(p_decimals - 7)
        } else {
            0
        };
        let p_ok = primary_present && p_norm > 0 && fresh(NOW, p_ts, MAX_ORACLE_AGE_SECS);
        let f_ok = fallback_present && f_price7 > 0 && fresh(NOW, f_ts, MAX_FALLBACK_AGE_SECS);
        let expected: Option<(i128, u64)> = match (p_ok, f_ok) {
            (true, true) => {
                if agree(p_norm, f_price7) {
                    Some((p_norm, p_ts))
                } else {
                    None
                }
            }
            (true, false) => Some((p_norm, p_ts)),
            (false, true) => Some((f_price7, NOW)),
            (false, false) => None,
        };
        let got = f
            .oracle
            .lastprice(&xlm(&f.env))
            .map(|q| (q.price, q.timestamp));
        assert_eq!(got, expected);
        if let Some((price, timestamp)) = got {
            assert!(price > 0);
            if p_ok {
                assert_eq!(timestamp, p_ts);
            } else {
                assert_eq!(timestamp, NOW);
            }
        }
    }
}
