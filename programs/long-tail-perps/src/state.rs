use crate::{constants::*, error::PerpError, math};
use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// The keeper allowed to push CoinGecko index prices.
    pub oracle_authority: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub faucet_amount: u64,
    pub faucet_cooldown: i64,
    pub paused: bool,
    pub market_count: u16,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace)]
pub struct MarketParams {
    /// Skew (in base units) at which the premium reaches 100% and funding hits its max.
    pub skew_scale: u64,
    /// Max funding per day, RATE_PRECISION (100_000 = 10%/day).
    pub max_funding_rate: u64,
    pub max_leverage: u16,
    pub maint_margin_bps: u16,
    pub taker_fee_bps: u16,
    pub liquidation_fee_bps: u16,
    /// Trading stops if the index is older than this many seconds.
    pub max_staleness: i64,
    /// Largest index move allowed in a single oracle update.
    pub max_price_move_bps: u16,
    /// Open interest cap per side, base units.
    pub max_oi: u64,
}

impl MarketParams {
    pub fn validate(&self) -> Result<()> {
        let ok = self.skew_scale > 0
            && self.max_funding_rate as i128 <= RATE_PRECISION
            && (1..=MAX_LEVERAGE_LIMIT).contains(&self.max_leverage)
            && self.maint_margin_bps > 0
            // maintenance margin must be below initial margin (1 / max_leverage)
            && (self.maint_margin_bps as i128) * (self.max_leverage as i128) < BPS
            && self.taker_fee_bps <= MAX_FEE_BPS
            && self.liquidation_fee_bps <= self.maint_margin_bps
            && self.max_staleness > 0
            && self.max_price_move_bps > 0
            && (self.max_price_move_bps as i128) <= BPS
            && self.max_oi > 0;
        require!(ok, PerpError::InvalidParams);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub id: u16,
    pub symbol: [u8; SYMBOL_LEN],
    pub params: MarketParams,
    pub index_price: u64,
    pub index_updated_at: i64,
    pub long_oi: u64,
    pub short_oi: u64,
    /// Running sum of funding per 1 unit of base, price units.
    pub cumulative_funding: i128,
    /// Last applied funding rate per day, for display.
    pub funding_rate: i64,
    pub last_funding_ts: i64,
    pub active: bool,
    pub bump: u8,
}

impl Market {
    pub fn skew(&self) -> i128 {
        self.long_oi as i128 - self.short_oi as i128
    }

    pub fn require_fresh(&self, now: i64) -> Result<()> {
        require!(
            now.saturating_sub(self.index_updated_at) <= self.params.max_staleness,
            PerpError::StalePrice
        );
        Ok(())
    }

    /// Bring cumulative funding up to `now` at the current skew.
    /// Must be called before any change to open interest or the index price.
    pub fn accrue_funding(&mut self, now: i64) -> Result<()> {
        let elapsed = now.saturating_sub(self.last_funding_ts);
        if elapsed <= 0 {
            return Ok(());
        }
        let rate = math::funding_rate(self.skew(), self.params.skew_scale, self.params.max_funding_rate)?;
        let delta = math::funding_delta(rate, self.index_price, elapsed)?;
        self.cumulative_funding = math::add(self.cumulative_funding, delta)?;
        self.funding_rate = rate as i64;
        self.last_funding_ts = now;
        Ok(())
    }

    /// Add (positive) or remove (negative) `size` from the open interest of its side.
    pub fn change_oi(&mut self, size: i64, opening: bool) -> Result<()> {
        let amount = size.unsigned_abs();
        let side = if size > 0 { &mut self.long_oi } else { &mut self.short_oi };
        *side = if opening {
            side.checked_add(amount).ok_or(PerpError::MathOverflow)?
        } else {
            side.checked_sub(amount).ok_or(PerpError::MathOverflow)?
        };
        if opening {
            require!(*side <= self.params.max_oi, PerpError::OpenInterestCap);
        }
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub market: Pubkey,
    /// Signed size in base units: positive long, negative short.
    pub size: i64,
    pub entry_price: u64,
    pub collateral: u64,
    pub last_cumulative_funding: i128,
    pub bump: u8,
}

pub struct Health {
    pub equity: i128,
    pub notional: i128,
    pub funding_owed: i128,
}

impl Position {
    /// Equity marked at the index price, including unsettled funding.
    pub fn health(&self, market: &Market) -> Result<Health> {
        let pnl = math::pnl(self.size, self.entry_price, market.index_price)?;
        let funding_owed = math::funding_owed(self.size, market.cumulative_funding, self.last_cumulative_funding)?;
        let equity = math::sub(math::add(self.collateral as i128, pnl)?, funding_owed)?;
        let notional = math::notional(self.size, market.index_price)?;
        Ok(Health { equity, notional, funding_owed })
    }

    /// Move unsettled funding into collateral. Fails if funding exceeds collateral.
    pub fn settle_funding(&mut self, market: &Market) -> Result<()> {
        let owed = math::funding_owed(self.size, market.cumulative_funding, self.last_cumulative_funding)?;
        let c = math::sub(self.collateral as i128, owed)?;
        require!(c >= 0, PerpError::Underwater);
        self.collateral = u64::try_from(c).map_err(|_| error!(PerpError::MathOverflow))?;
        self.last_cumulative_funding = market.cumulative_funding;
        Ok(())
    }

    /// Initial margin: equity must cover notional / max_leverage.
    pub fn require_initial_margin(&self, market: &Market) -> Result<()> {
        let h = self.health(market)?;
        require!(
            math::mul(h.equity, market.params.max_leverage as i128)? >= h.notional,
            PerpError::InsufficientMargin
        );
        Ok(())
    }

    pub fn is_liquidatable(&self, market: &Market) -> Result<bool> {
        let h = self.health(market)?;
        Ok(h.equity < math::bps_of(h.notional, market.params.maint_margin_bps)?)
    }
}

#[account]
#[derive(InitSpace)]
pub struct FaucetClaim {
    pub user: Pubkey,
    pub last_claim: i64,
    pub total_claimed: u64,
    pub bump: u8,
}
