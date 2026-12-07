//! The Pit: perpetual futures on CoinGecko category indexes, used as a prediction
//! market and settled in play chips (a devnet test token) on Solana.

pub mod constants;
pub mod error;
pub mod instructions;
pub mod math;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("3Xn8oQCYSfVSmt6QRfJj1TtJL1JpXvB79od3kxncWZy8");

#[program]
pub mod long_tail_perps {
    use super::*;

    // ---- admin ----

    pub fn initialize(ctx: Context<Initialize>, oracle_authority: Pubkey, faucet_amount: u64, faucet_cooldown: i64) -> Result<()> {
        let bump = ctx.bumps.config;
        ctx.accounts.process(bump, oracle_authority, faucet_amount, faucet_cooldown)
    }

    pub fn create_market(ctx: Context<CreateMarket>, symbol: [u8; SYMBOL_LEN], params: MarketParams, initial_price: u64) -> Result<()> {
        let bump = ctx.bumps.market;
        ctx.accounts.process(bump, symbol, params, initial_price)
    }

    pub fn set_market_params(ctx: Context<AdminMarket>, params: MarketParams) -> Result<()> {
        ctx.accounts.set_params(params)
    }

    pub fn set_market_active(ctx: Context<AdminMarket>, active: bool) -> Result<()> {
        ctx.accounts.market.active = active;
        Ok(())
    }

    pub fn set_paused(ctx: Context<AdminConfig>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    pub fn set_oracle_authority(ctx: Context<AdminConfig>, oracle_authority: Pubkey) -> Result<()> {
        ctx.accounts.config.oracle_authority = oracle_authority;
        Ok(())
    }

    pub fn set_admin(ctx: Context<AdminConfig>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.admin = new_admin;
        Ok(())
    }

    pub fn set_token_metadata(ctx: Context<SetTokenMetadata>, name: String, symbol: String, uri: String) -> Result<()> {
        ctx.accounts.process(name, symbol, uri)
    }

    pub fn fund_vault(ctx: Context<FundVault>, amount: u64) -> Result<()> {
        ctx.accounts.process(amount)
    }

    // ---- oracle ----

    pub fn update_index(ctx: Context<UpdateIndex>, price: u64) -> Result<()> {
        ctx.accounts.process(price)
    }

    // ---- users ----

    pub fn claim_faucet(ctx: Context<ClaimFaucet>) -> Result<()> {
        let bump = ctx.bumps.claim;
        ctx.accounts.process(bump)
    }

    pub fn open_position(ctx: Context<OpenPosition>, delta: i64, collateral_in: u64, acceptable_price: u64) -> Result<()> {
        let bump = ctx.bumps.position;
        ctx.accounts.process(bump, delta, collateral_in, acceptable_price)
    }

    pub fn close_position(ctx: Context<ClosePosition>, acceptable_price: u64) -> Result<()> {
        ctx.accounts.process(acceptable_price)
    }

    pub fn deposit_collateral(ctx: Context<ModifyCollateral>, amount: u64) -> Result<()> {
        ctx.accounts.deposit(amount)
    }

    pub fn withdraw_collateral(ctx: Context<ModifyCollateral>, amount: u64) -> Result<()> {
        ctx.accounts.withdraw(amount)
    }

    pub fn liquidate(ctx: Context<Liquidate>) -> Result<()> {
        ctx.accounts.process()
    }
}
