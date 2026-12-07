use crate::{constants::*, error::PerpError, state::*};
use anchor_lang::prelude::*;
use anchor_spl::{
    metadata::{
        self, mpl_token_metadata::types::DataV2, CreateMetadataAccountsV3, Metadata, UpdateMetadataAccountsV2,
    },
    token::Mint,
};

// Metaplex limits
const MAX_NAME: usize = 32;
const MAX_SYMBOL: usize = 10;
const MAX_URI: usize = 200;

/// Give the chips token a name, symbol and logo that wallets can show.
/// The mint authority is the config PDA, so only the program can do this; only the admin can call it.
#[derive(Accounts)]
pub struct SetTokenMetadata<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ PerpError::Unauthorized, has_one = mint)]
    pub config: Account<'info, Config>,
    pub mint: Account<'info, Mint>,
    /// CHECK: the Metaplex metadata PDA of our mint (address enforced by the seeds below);
    /// the Metaplex program creates and validates its contents.
    #[account(
        mut,
        seeds = [b"metadata", token_metadata_program.key().as_ref(), mint.key().as_ref()],
        bump,
        seeds::program = token_metadata_program.key(),
    )]
    pub metadata: UncheckedAccount<'info>,
    pub token_metadata_program: Program<'info, Metadata>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

impl SetTokenMetadata<'_> {
    pub fn process(&mut self, name: String, symbol: String, uri: String) -> Result<()> {
        require!(
            !name.is_empty()
                && name.len() <= MAX_NAME
                && !symbol.is_empty()
                && symbol.len() <= MAX_SYMBOL
                && uri.len() <= MAX_URI
                && uri.starts_with("https://"),
            PerpError::InvalidParams
        );
        let data = DataV2 { name, symbol, uri, seller_fee_basis_points: 0, creators: None, collection: None, uses: None };
        let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[self.config.bump]]];

        if self.metadata.data_is_empty() {
            metadata::create_metadata_accounts_v3(
                CpiContext::new_with_signer(
                    self.token_metadata_program.key(),
                    CreateMetadataAccountsV3 {
                        metadata: self.metadata.to_account_info(),
                        mint: self.mint.to_account_info(),
                        mint_authority: self.config.to_account_info(),
                        payer: self.admin.to_account_info(),
                        update_authority: self.config.to_account_info(),
                        system_program: self.system_program.to_account_info(),
                        rent: self.rent.to_account_info(),
                    },
                    seeds,
                ),
                data,
                true, // mutable, so the name or logo can be fixed later
                true,
                None,
            )
        } else {
            metadata::update_metadata_accounts_v2(
                CpiContext::new_with_signer(
                    self.token_metadata_program.key(),
                    UpdateMetadataAccountsV2 {
                        metadata: self.metadata.to_account_info(),
                        update_authority: self.config.to_account_info(),
                    },
                    seeds,
                ),
                None,
                Some(data),
                None,
                None,
            )
        }
    }
}
