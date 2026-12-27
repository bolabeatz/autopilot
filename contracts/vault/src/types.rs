use soroban_sdk::{contracttype, Address};

pub const MIN_INTERVAL_SECS: u64 = 60;
pub const DEFAULT_SLIPPAGE_BPS: u32 = 100;
pub const MAX_SLIPPAGE_BPS: u32 = 200;
pub const MAX_KEEPER_FEE_BPS: u32 = 100;
pub const ORACLE_DECIMALS: u32 = 7;
pub const DEFAULT_MAX_ORACLE_AGE: u64 = 300;
pub const MAX_ORACLE_AGE_SECS: u64 = 300;
/// Aquarius routes on Stellar testnet can use up to 4 hops (for example USDC -> AQUA -> ... -> XLM).
pub const MAX_SWAP_HOPS: u32 = 4;
pub const TIME_FUTURE_TOLERANCE: u64 = 60;
pub const MIN_ORDER_AMOUNT: i128 = 10_000_000;

/// Persistent storage TTL bump (spike S6): about 30 days at 5 s per ledger.
pub const TTL_EXTEND_TO_LEDGERS: u32 = 518_400;
/// Extend only when the remaining TTL is below this value (about 7 days).
pub const TTL_THRESHOLD_LEDGERS: u32 = 120_960;

/// Native XLM Stellar Asset Contract (SAC) on testnet.
/// The MVP is testnet only. Mainnet uses a different native SAC address.
pub const XLM_SAC_TESTNET: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub owner: Address,
    pub xlm: Address,
    pub quote_asset: Address,
    pub router: Address,
    pub oracle: Address,
    pub max_slippage_bps: u32,
    pub max_oracle_age_secs: u64,
    pub keeper_fee_bps: u32,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Dca = 0,
    Trigger = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TriggerDir {
    Above = 0,
    Below = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Active = 0,
    Cancelled = 1,
    Completed = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub kind: Kind,
    pub token_in: Address,
    pub token_out: Address,
    pub amount_in: i128,
    pub remaining_in: i128,
    pub interval_secs: u64,
    pub next_run_at: u64,
    pub trigger_price: i128,
    pub trigger_dir: TriggerDir,
    pub expires_at: u64,
    pub max_slippage_bps: u32,
    pub status: Status,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    NextOrderId,
    OrderIds,
    Order(u64),
    Locked,
}
