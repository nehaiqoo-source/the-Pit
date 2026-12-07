use crate::{constants::*, error::PerpError, state::*};
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount};

/// One-time setup. Only the program's upgrade authority can call it, so nobody
/// can front-run the deploy and make themselves admin.
#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(
        init, payer = admin, seeds = [MINT_SEED], bump,
        mint::decimals = COLLATERAL_DECIMALS, mint::authority = config,
    )]
    pub mint: Account<'info, Mint>,
    #[account(
        init, payer = admin, seeds = [VAULT_SEED], bump,
        token::mint = mint, token::authority = config,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ PerpError::Unauthorized)]
    pub program: Program<'info, crate::program::LongTailPerps>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ PerpError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

impl Initialize<'_> {
    pub fn process(&mut self, bump: u8, oracle_authority: Pubkey, faucet_amount: u64, faucet_cooldown: i64) -> Result<()> {
        require!(faucet_amount > 0 && faucet_cooldown > 0, PerpError::InvalidParams);
        self.config.set_inner(Config {
            admin: self.admin.key(),
            oracle_authority,
            mint: self.mint.key(),
            vault: self.vault.key(),
            faucet_amount,
            faucet_cooldown,
            paused: false,
            market_count: 0,
            bump,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PerpError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(
        init, payer = admin, space = 8 + Market::INIT_SPACE,
        seeds = [MARKET_SEED, &config.market_count.to_le_bytes()], bump,
    )]
    pub market: Account<'info, Market>,
    pub system_program: Program<'info, System>,
}

impl CreateMarket<'_> {
    pub fn process(&mut self, bump: u8, symbol: [u8; SYMBOL_LEN], params: MarketParams, initial_price: u64) -> Result<()> {
        params.validate()?;
        require!(initial_price > 0, PerpError::InvalidPrice);
        let now = Clock::get()?.unix_timestamp;
        let id = self.config.market_count;
        self.market.set_inner(Market {
            id,
            symbol,
            params,
            index_price: initial_price,
            index_updated_at: now,
            long_oi: 0,
            short_oi: 0,
            cumulative_funding: 0,
            funding_rate: 0,
            last_funding_ts: now,
            active: true,
            bump,
        });
        self.config.market_count = id.checked_add(1).ok_or(PerpError::MathOverflow)?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PerpError::Unauthorized)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct AdminMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PerpError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

impl AdminMarket<'_> {
    pub fn set_params(&mut self, params: MarketParams) -> Result<()> {
        params.validate()?;
        // Settle funding at the old parameters before switching.
        self.market.accrue_funding(Clock::get()?.unix_timestamp)?;
        self.market.params = params;
        Ok(())
    }
}

/// Mint pUSDC into the vault so it can pay out winning traders.
#[derive(Accounts)]
pub struct FundVault<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PerpError::Unauthorized, has_one = mint, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

impl FundVault<'_> {
    pub fn process(&mut self, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::ZeroAmount);
        let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[self.config.bump]]];
        token::mint_to(
            CpiContext::new_with_signer(
                self.token_program.key(),
                MintTo {
                    mint: self.mint.to_account_info(),
                    to: self.vault.to_account_info(),
                    authority: self.config.to_account_info(),
                },
                seeds,
            ),
            amount,
        )
    }
}
