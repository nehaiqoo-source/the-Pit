use crate::{constants::*, error::PerpError, state::*};
use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, MintTo, Token, TokenAccount},
};

/// Free test chips: `faucet_amount` per wallet, once per `faucet_cooldown` seconds.
#[derive(Accounts)]
pub struct ClaimFaucet<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    #[account(
        init_if_needed, payer = user, space = 8 + FaucetClaim::INIT_SPACE,
        seeds = [FAUCET_SEED, user.key().as_ref()], bump,
    )]
    pub claim: Account<'info, FaucetClaim>,
    #[account(
        init_if_needed, payer = user,
        associated_token::mint = mint, associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

impl ClaimFaucet<'_> {
    pub fn process(&mut self, bump: u8) -> Result<()> {
        require!(!self.config.paused, PerpError::Paused);
        let now = Clock::get()?.unix_timestamp;
        let claim = &mut self.claim;
        if claim.user == Pubkey::default() {
            claim.user = self.user.key();
            claim.bump = bump;
        } else {
            require!(
                now.saturating_sub(claim.last_claim) >= self.config.faucet_cooldown,
                PerpError::FaucetCooldown
            );
        }
        let amount = self.config.faucet_amount;
        claim.last_claim = now;
        claim.total_claimed = claim.total_claimed.saturating_add(amount);

        let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[self.config.bump]]];
        token::mint_to(
            CpiContext::new_with_signer(
                self.token_program.key(),
                MintTo {
                    mint: self.mint.to_account_info(),
                    to: self.user_token.to_account_info(),
                    authority: self.config.to_account_info(),
                },
                seeds,
            ),
            amount,
        )
    }
}
