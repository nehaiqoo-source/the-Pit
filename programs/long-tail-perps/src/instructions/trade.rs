use crate::{constants::*, error::PerpError, math, state::*};
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

#[event]
pub struct PositionOpened {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub delta: i64,
    pub fill_price: u64,
    pub fee: u64,
    pub size: i64,
    pub entry_price: u64,
    pub collateral: u64,
}

#[event]
pub struct PositionClosed {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub size: i64,
    pub entry_price: u64,
    pub fill_price: u64,
    pub pnl: i64,
    pub funding: i64,
    pub fee: u64,
    pub payout: u64,
}

#[event]
pub struct PositionLiquidated {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub liquidator: Pubkey,
    pub size: i64,
    pub index_price: u64,
    pub equity: i64,
    pub reward: u64,
}

fn to_u64(v: i128) -> Result<u64> {
    u64::try_from(v).map_err(|_| error!(PerpError::MathOverflow))
}

fn to_i64(v: i128) -> Result<i64> {
    i64::try_from(v).map_err(|_| error!(PerpError::MathOverflow))
}

fn transfer_in<'info>(
    token_program: &Program<'info, Token>,
    from: &Account<'info, TokenAccount>,
    mint: &Account<'info, Mint>,
    vault: &Account<'info, TokenAccount>,
    owner: &Signer<'info>,
    amount: u64,
) -> Result<()> {
    token::transfer_checked(
        CpiContext::new(
            token_program.key(),
            TransferChecked {
                from: from.to_account_info(),
                mint: mint.to_account_info(),
                to: vault.to_account_info(),
                authority: owner.to_account_info(),
            },
        ),
        amount,
        COLLATERAL_DECIMALS,
    )
}

fn transfer_out<'info>(
    token_program: &Program<'info, Token>,
    vault: &Account<'info, TokenAccount>,
    mint: &Account<'info, Mint>,
    to: &Account<'info, TokenAccount>,
    config: &Account<'info, Config>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[config.bump]]];
    token::transfer_checked(
        CpiContext::new_with_signer(
            token_program.key(),
            TransferChecked {
                from: vault.to_account_info(),
                mint: mint.to_account_info(),
                to: to.to_account_info(),
                authority: config.to_account_info(),
            },
            seeds,
        ),
        amount,
        COLLATERAL_DECIMALS,
    )
}

/// Accounts shared by every trader action. The position PDA is tied to
/// (market, owner), so a trader can only ever touch their own position.
#[derive(Accounts)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        init_if_needed, payer = owner, space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump,
    )]
    pub position: Account<'info, Position>,
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

impl OpenPosition<'_> {
    /// Open a position, or add to one in the same direction.
    /// `delta` > 0 goes long, < 0 goes short. `acceptable_price` is the worst fill you accept.
    pub fn process(&mut self, bump: u8, delta: i64, collateral_in: u64, acceptable_price: u64) -> Result<()> {
        require!(!self.config.paused, PerpError::Paused);
        require!(delta != 0 && delta != i64::MIN, PerpError::ZeroSize);
        let now = Clock::get()?.unix_timestamp;
        let market = &mut self.market;
        require!(market.active, PerpError::MarketInactive);
        market.require_fresh(now)?;
        market.accrue_funding(now)?;

        let pos = &mut self.position;
        if pos.owner == Pubkey::default() {
            pos.owner = self.owner.key();
            pos.market = market.key();
            pos.bump = bump;
        }
        if pos.size == 0 {
            pos.entry_price = 0;
            pos.last_cumulative_funding = market.cumulative_funding;
        } else {
            require!((pos.size > 0) == (delta > 0), PerpError::WrongDirection);
        }

        if collateral_in > 0 {
            transfer_in(&self.token_program, &self.owner_token, &self.mint, &self.vault, &self.owner, collateral_in)?;
            pos.collateral = pos.collateral.checked_add(collateral_in).ok_or(PerpError::MathOverflow)?;
        }
        pos.settle_funding(market)?;

        let fill = math::fill_price(market.index_price, market.skew(), delta as i128, market.params.skew_scale)?;
        if delta > 0 {
            require!(fill <= acceptable_price, PerpError::Slippage);
        } else {
            require!(fill >= acceptable_price, PerpError::Slippage);
        }

        let fee = math::bps_of(math::notional(delta, fill)?, market.params.taker_fee_bps)?;
        let c = math::sub(pos.collateral as i128, fee)?;
        require!(c >= 0, PerpError::InsufficientMargin);
        pos.collateral = to_u64(c)?;

        pos.entry_price = if pos.size == 0 { fill } else { math::avg_entry(pos.size, pos.entry_price, delta, fill)? };
        pos.size = pos.size.checked_add(delta).ok_or(PerpError::MathOverflow)?;
        market.change_oi(delta, true)?;
        pos.require_initial_margin(market)?;

        emit!(PositionOpened {
            owner: pos.owner,
            market: pos.market,
            delta,
            fill_price: fill,
            fee: to_u64(fee)?,
            size: pos.size,
            entry_price: pos.entry_price,
            collateral: pos.collateral,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        mut, close = owner, has_one = owner,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump = position.bump,
    )]
    pub position: Account<'info, Position>,
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

impl ClosePosition<'_> {
    /// Close the whole position and withdraw everything left.
    pub fn process(&mut self, acceptable_price: u64) -> Result<()> {
        require!(!self.config.paused, PerpError::Paused);
        let now = Clock::get()?.unix_timestamp;
        let market = &mut self.market;
        market.require_fresh(now)?;
        market.accrue_funding(now)?;

        let pos = &self.position;
        let size = pos.size;
        let payout = if size == 0 {
            // Leftover collateral without a position: just return it.
            emit!(PositionClosed {
                owner: pos.owner, market: pos.market, size: 0, entry_price: 0, fill_price: 0,
                pnl: 0, funding: 0, fee: 0, payout: pos.collateral,
            });
            pos.collateral
        } else {
            let fill = math::fill_price(market.index_price, market.skew(), -(size as i128), market.params.skew_scale)?;
            if size > 0 {
                require!(fill >= acceptable_price, PerpError::Slippage);
            } else {
                require!(fill <= acceptable_price, PerpError::Slippage);
            }
            let pnl = math::pnl(size, pos.entry_price, fill)?;
            let funding = math::funding_owed(size, market.cumulative_funding, pos.last_cumulative_funding)?;
            let fee = math::bps_of(math::notional(size, fill)?, market.params.taker_fee_bps)?;
            let equity = math::sub(math::sub(math::add(pos.collateral as i128, pnl)?, funding)?, fee)?;
            // Bad debt (negative equity) is absorbed by the vault; the trader gets 0.
            let payout = to_u64(equity.max(0))?;
            market.change_oi(size, false)?;
            emit!(PositionClosed {
                owner: pos.owner, market: pos.market, size, entry_price: pos.entry_price, fill_price: fill,
                pnl: to_i64(pnl)?, funding: to_i64(funding)?, fee: to_u64(fee)?, payout,
            });
            payout
        };
        transfer_out(&self.token_program, &self.vault, &self.mint, &self.owner_token, &self.config, payout)
    }
}

#[derive(Accounts)]
pub struct ModifyCollateral<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        mut, has_one = owner,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump = position.bump,
    )]
    pub position: Account<'info, Position>,
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

impl ModifyCollateral<'_> {
    /// Adding margin is always allowed (even when paused): it only makes a position safer.
    pub fn deposit(&mut self, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::ZeroAmount);
        require!(self.position.size != 0, PerpError::NoPosition);
        transfer_in(&self.token_program, &self.owner_token, &self.mint, &self.vault, &self.owner, amount)?;
        let pos = &mut self.position;
        pos.collateral = pos.collateral.checked_add(amount).ok_or(PerpError::MathOverflow)?;
        Ok(())
    }

    pub fn withdraw(&mut self, amount: u64) -> Result<()> {
        require!(!self.config.paused, PerpError::Paused);
        require!(amount > 0, PerpError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        let market = &mut self.market;
        market.require_fresh(now)?;
        market.accrue_funding(now)?;
        let pos = &mut self.position;
        require!(pos.size != 0, PerpError::NoPosition);
        pos.settle_funding(market)?;
        pos.collateral = pos.collateral.checked_sub(amount).ok_or(PerpError::InsufficientMargin)?;
        pos.require_initial_margin(market)?;
        transfer_out(&self.token_program, &self.vault, &self.mint, &self.owner_token, &self.config, amount)
    }
}

/// Anyone can liquidate a position below maintenance margin and earn a fee.
/// It is closed at the index price (no premium), so the liquidator can't move the fill.
#[derive(Accounts)]
pub struct Liquidate<'info> {
    pub liquidator: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        mut, close = owner, has_one = owner,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump = position.bump,
    )]
    pub position: Account<'info, Position>,
    /// CHECK: receives the position's rent; must match position.owner (has_one above).
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub liquidator_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

impl Liquidate<'_> {
    pub fn process(&mut self) -> Result<()> {
        require!(!self.config.paused, PerpError::Paused);
        let now = Clock::get()?.unix_timestamp;
        let market = &mut self.market;
        market.require_fresh(now)?;
        market.accrue_funding(now)?;
        let pos = &self.position;
        require!(pos.size != 0, PerpError::NoPosition);
        require!(pos.is_liquidatable(market)?, PerpError::NotLiquidatable);

        let h = pos.health(market)?;
        let reward = h.equity.max(0).min(math::bps_of(h.notional, market.params.liquidation_fee_bps)?);
        let reward = to_u64(reward)?;
        market.change_oi(pos.size, false)?;
        // Whatever equity is left after the reward stays in the vault as insurance.
        emit!(PositionLiquidated {
            owner: pos.owner,
            market: pos.market,
            liquidator: self.liquidator.key(),
            size: pos.size,
            index_price: market.index_price,
            equity: to_i64(h.equity)?,
            reward,
        });
        transfer_out(&self.token_program, &self.vault, &self.mint, &self.liquidator_token, &self.config, reward)
    }
}
