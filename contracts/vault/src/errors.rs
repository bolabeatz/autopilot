use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotOwner = 1,
    Paused = 2,
    OrderNotFound = 3,
    OrderNotActive = 4,
    NotDue = 5,
    Expired = 6,
    TriggerNotMet = 7,
    StaleOracle = 8,
    SlippageTooHigh = 9,
    InvalidAmount = 10,
    InvalidInterval = 11,
    UnsupportedAsset = 12,
    InsufficientBalance = 13,
    RouterResultBelowMin = 14,
    MathOverflow = 15,
    InvalidSlippage = 16,
    OrderExhausted = 17,
    InvalidSwapChain = 18,
    Reentrancy = 19,
    InvalidKeeperFee = 20,
}
