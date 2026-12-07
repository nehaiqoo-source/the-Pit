use anchor_lang::prelude::*;

#[error_code]
pub enum PerpError {
    #[msg("Only the admin can do this")]
    Unauthorized,
    #[msg("Only the oracle keeper can update prices")]
    NotOracle,
    #[msg("The exchange is paused")]
    Paused,
    #[msg("This market is not active")]
    MarketInactive,
    #[msg("Index price is stale; wait for the next oracle update")]
    StalePrice,
    #[msg("Price must be greater than zero")]
    InvalidPrice,
    #[msg("Price moved more than the per-update limit")]
    PriceMoveTooLarge,
    #[msg("Invalid market parameters")]
    InvalidParams,
    #[msg("Size must be non-zero")]
    ZeroSize,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Use close to reduce or flip a position")]
    WrongDirection,
    #[msg("No open position")]
    NoPosition,
    #[msg("Fill price is worse than your limit")]
    Slippage,
    #[msg("Not enough margin for this leverage")]
    InsufficientMargin,
    #[msg("Position is underwater and can only be liquidated")]
    Underwater,
    #[msg("Position is healthy and cannot be liquidated")]
    NotLiquidatable,
    #[msg("Open interest cap reached for this side")]
    OpenInterestCap,
    #[msg("Faucet already claimed; try again after the cooldown")]
    FaucetCooldown,
    #[msg("Math overflow")]
    MathOverflow,
}
