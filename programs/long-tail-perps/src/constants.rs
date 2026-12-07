use anchor_lang::prelude::*;

// Fixed-point scales. Prices, sizes and chips amounts all use 6 decimals.
pub const PRICE_PRECISION: i128 = 1_000_000;
pub const BASE_PRECISION: i128 = 1_000_000;
/// Funding rates: 1_000_000 = 100% per day.
pub const RATE_PRECISION: i128 = 1_000_000;
pub const BPS: i128 = 10_000;
pub const SECONDS_PER_DAY: i128 = 86_400;

pub const COLLATERAL_DECIMALS: u8 = 6;
pub const SYMBOL_LEN: usize = 16;

/// Hard limits on market parameters, so a bad admin call can't create a broken market.
pub const MAX_LEVERAGE_LIMIT: u16 = 20;
pub const MAX_FEE_BPS: u16 = 100;
pub const MAX_PREMIUM_BPS: i128 = 1_000; // fill price is never more than 10% from index

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";
#[constant]
pub const MINT_SEED: &[u8] = b"pusdc"; // old name, kept so the deployed mint address stays the same
#[constant]
pub const VAULT_SEED: &[u8] = b"vault";
#[constant]
pub const MARKET_SEED: &[u8] = b"market";
#[constant]
pub const POSITION_SEED: &[u8] = b"position";
#[constant]
pub const FAUCET_SEED: &[u8] = b"faucet";
