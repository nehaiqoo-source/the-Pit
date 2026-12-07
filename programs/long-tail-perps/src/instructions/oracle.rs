use crate::{constants::*, error::PerpError, math, state::*};
use anchor_lang::prelude::*;

#[event]
pub struct IndexUpdated {
    pub market: Pubkey,
    pub price: u64,
    pub funding_rate: i64,
    pub ts: i64,
}

/// The keeper pushes a new CoinGecko index value.
#[derive(Accounts)]
pub struct UpdateIndex<'info> {
    pub oracle: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = config.oracle_authority == oracle.key() @ PerpError::NotOracle)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

impl UpdateIndex<'_> {
    pub fn process(&mut self, price: u64) -> Result<()> {
        require!(price > 0, PerpError::InvalidPrice);
        let now = Clock::get()?.unix_timestamp;
        let m = &mut self.market;
        // Funding up to now is charged at the old price.
        m.accrue_funding(now)?;

        // Sanity limit per update: protects against a keeper bug (wrong decimals,
        // bad API response) moving every position at once.
        let old = m.index_price as i128;
        let moved = math::mul((price as i128 - old).abs(), BPS)? / old;
        require!(moved <= m.params.max_price_move_bps as i128, PerpError::PriceMoveTooLarge);

        m.index_price = price;
        m.index_updated_at = now;
        emit!(IndexUpdated { market: m.key(), price, funding_rate: m.funding_rate, ts: now });
        Ok(())
    }
}
