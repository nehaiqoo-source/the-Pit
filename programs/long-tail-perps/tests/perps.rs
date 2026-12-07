//! End-to-end tests against the compiled program in LiteSVM.
//! Run `anchor build` first; it produces target/deploy/long_tail_perps.so.

use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{bpf_loader_upgradeable, instruction::Instruction, system_program},
    AccountDeserialize, InstructionData, ToAccountMetas,
};
use anchor_spl::{associated_token::get_associated_token_address, token::TokenAccount};
use litesvm::LiteSVM;
use long_tail_perps::{
    accounts as acc, instruction as ix, Market, MarketParams, Position, CONFIG_SEED, FAUCET_SEED, MARKET_SEED, MINT_SEED,
    POSITION_SEED, SYMBOL_LEN, VAULT_SEED,
};
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

const P: u64 = 1_000_000; // 1.0 in 6 decimals
const START: i64 = 1_765_000_000;
const FAUCET: u64 = 10_000 * P;
const DAY: i64 = 86_400;

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &long_tail_perps::id()).0
}

fn params() -> MarketParams {
    MarketParams {
        skew_scale: 1_000_000 * P, // 1M units
        max_funding_rate: 100_000, // 10%/day
        max_leverage: 10,
        maint_margin_bps: 500, // 5%
        taker_fee_bps: 10,     // 0.1%
        liquidation_fee_bps: 100,
        max_staleness: 900,
        max_price_move_bps: 2_000,
        max_oi: 500_000 * P,
    }
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    oracle: Keypair,
    config: Pubkey,
    mint: Pubkey,
    vault: Pubkey,
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let program_id = long_tail_perps::id();
        svm.add_program(program_id, include_bytes!("../../../target/deploy/long_tail_perps.so")).unwrap();
        let admin = Keypair::new();
        let oracle = Keypair::new();
        svm.airdrop(&admin.pubkey(), 100_000_000_000).unwrap();
        svm.airdrop(&oracle.pubkey(), 10_000_000_000).unwrap();

        // Make `admin` the program's upgrade authority, as `anchor deploy` would.
        let pd = Pubkey::find_program_address(&[program_id.as_ref()], &bpf_loader_upgradeable::id()).0;
        let mut acct = svm.get_account(&pd).unwrap();
        acct.data[12] = 1;
        acct.data[13..45].copy_from_slice(admin.pubkey().as_ref());
        svm.set_account(pd, acct).unwrap();

        let mut env = Env {
            svm,
            admin,
            oracle,
            config: pda(&[CONFIG_SEED]),
            mint: pda(&[MINT_SEED]),
            vault: pda(&[VAULT_SEED]),
        };
        env.set_time(START);
        env
    }

    fn program_data(&self) -> Pubkey {
        Pubkey::find_program_address(&[long_tail_perps::id().as_ref()], &bpf_loader_upgradeable::id()).0
    }

    fn set_time(&mut self, ts: i64) {
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp = ts;
        c.slot += 1;
        self.svm.set_sysvar(&c);
    }

    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), String> {
        self.svm.expire_blockhash();
        let bh = self.svm.latest_blockhash();
        let msg = Message::new_with_blockhash(ixs, Some(&signers[0].pubkey()), &bh);
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
        self.svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
    }

    fn ix(&self, accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
        Instruction { program_id: long_tail_perps::id(), accounts: accounts.to_account_metas(None), data: data.data() }
    }

    fn init_ix(&self, admin: &Pubkey) -> Instruction {
        self.ix(
            acc::Initialize {
                admin: *admin,
                config: self.config,
                mint: self.mint,
                vault: self.vault,
                program: long_tail_perps::id(),
                program_data: self.program_data(),
                token_program: anchor_spl::token::ID,
                system_program: system_program::ID,
            },
            ix::Initialize { oracle_authority: self.oracle.pubkey(), faucet_amount: FAUCET, faucet_cooldown: DAY },
        )
    }

    fn initialize(&mut self) {
        let i = self.init_ix(&self.admin.pubkey());
        let admin = self.admin.insecure_clone();
        self.send(&[i], &[&admin]).unwrap();
    }

    fn market(&self, id: u16) -> Pubkey {
        pda(&[MARKET_SEED, &id.to_le_bytes()])
    }

    fn create_market_ix(&self, signer: &Pubkey, id: u16, p: MarketParams, price: u64) -> Instruction {
        let mut symbol = [0u8; SYMBOL_LEN];
        symbol[..4].copy_from_slice(b"MEME");
        self.ix(
            acc::CreateMarket { admin: *signer, config: self.config, market: self.market(id), system_program: system_program::ID },
            ix::CreateMarket { symbol, params: p, initial_price: price },
        )
    }

    /// Initialized exchange with one market at $10 and a funded vault.
    fn ready() -> Self {
        let mut env = Env::new();
        env.initialize();
        let i = env.create_market_ix(&env.admin.pubkey(), 0, params(), 10 * P);
        let admin = env.admin.insecure_clone();
        env.send(&[i], &[&admin]).unwrap();
        let f = env.ix(
            acc::FundVault { admin: admin.pubkey(), config: env.config, mint: env.mint, vault: env.vault, token_program: anchor_spl::token::ID },
            ix::FundVault { amount: 1_000_000 * P },
        );
        env.send(&[f], &[&admin]).unwrap();
        env
    }

    fn user(&mut self) -> Keypair {
        let u = Keypair::new();
        self.svm.airdrop(&u.pubkey(), 10_000_000_000).unwrap();
        self.claim(&u).unwrap();
        u
    }

    fn claim(&mut self, u: &Keypair) -> Result<(), String> {
        let i = self.ix(
            acc::ClaimFaucet {
                user: u.pubkey(),
                config: self.config,
                mint: self.mint,
                claim: pda(&[FAUCET_SEED, u.pubkey().as_ref()]),
                user_token: self.ata(&u.pubkey()),
                token_program: anchor_spl::token::ID,
                associated_token_program: anchor_spl::associated_token::ID,
                system_program: system_program::ID,
            },
            ix::ClaimFaucet {},
        );
        self.send(&[i], &[u])
    }

    fn ata(&self, owner: &Pubkey) -> Pubkey {
        get_associated_token_address(owner, &self.mint)
    }

    fn balance(&self, owner: &Pubkey) -> u64 {
        self.token_amount(&self.ata(owner))
    }

    fn token_amount(&self, addr: &Pubkey) -> u64 {
        let a = self.svm.get_account(addr).unwrap();
        TokenAccount::try_deserialize(&mut a.data.as_slice()).unwrap().amount
    }

    fn position_key(&self, market: u16, owner: &Pubkey) -> Pubkey {
        pda(&[POSITION_SEED, self.market(market).as_ref(), owner.as_ref()])
    }

    fn position(&self, market: u16, owner: &Pubkey) -> Option<Position> {
        let a = self.svm.get_account(&self.position_key(market, owner))?;
        if a.data.is_empty() {
            return None;
        }
        Some(Position::try_deserialize(&mut a.data.as_slice()).unwrap())
    }

    fn market_state(&self, id: u16) -> Market {
        let a = self.svm.get_account(&self.market(id)).unwrap();
        Market::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    fn update_index(&mut self, signer: &Keypair, price: u64) -> Result<(), String> {
        let i = self.ix(
            acc::UpdateIndex { oracle: signer.pubkey(), config: self.config, market: self.market(0) },
            ix::UpdateIndex { price },
        );
        self.send(&[i], &[signer])
    }

    fn oracle_set(&mut self, price: u64) {
        let o = self.oracle.insecure_clone();
        self.update_index(&o, price).unwrap();
    }

    fn open(&mut self, u: &Keypair, delta: i64, collateral: u64, limit: u64) -> Result<(), String> {
        let i = self.ix(
            acc::OpenPosition {
                owner: u.pubkey(),
                config: self.config,
                market: self.market(0),
                position: self.position_key(0, &u.pubkey()),
                mint: self.mint,
                vault: self.vault,
                owner_token: self.ata(&u.pubkey()),
                token_program: anchor_spl::token::ID,
                system_program: system_program::ID,
            },
            ix::OpenPosition { delta, collateral_in: collateral, acceptable_price: limit },
        );
        self.send(&[i], &[u])
    }

    fn close(&mut self, u: &Keypair, limit: u64) -> Result<(), String> {
        let i = self.ix(
            acc::ClosePosition {
                owner: u.pubkey(),
                config: self.config,
                market: self.market(0),
                position: self.position_key(0, &u.pubkey()),
                mint: self.mint,
                vault: self.vault,
                owner_token: self.ata(&u.pubkey()),
                token_program: anchor_spl::token::ID,
            },
            ix::ClosePosition { acceptable_price: limit },
        );
        self.send(&[i], &[u])
    }

    fn collateral_ix(&self, u: &Pubkey, data: impl InstructionData) -> Instruction {
        self.ix(
            acc::ModifyCollateral {
                owner: *u,
                config: self.config,
                market: self.market(0),
                position: self.position_key(0, u),
                mint: self.mint,
                vault: self.vault,
                owner_token: self.ata(u),
                token_program: anchor_spl::token::ID,
            },
            data,
        )
    }

    fn liquidate(&mut self, liq: &Keypair, owner: &Pubkey) -> Result<(), String> {
        let i = self.ix(
            acc::Liquidate {
                liquidator: liq.pubkey(),
                config: self.config,
                market: self.market(0),
                position: self.position_key(0, owner),
                owner: *owner,
                mint: self.mint,
                vault: self.vault,
                liquidator_token: self.ata(&liq.pubkey()),
                token_program: anchor_spl::token::ID,
            },
            ix::Liquidate {},
        );
        self.send(&[i], &[liq])
    }

    fn set_paused(&mut self, paused: bool) {
        let i = self.ix(acc::AdminConfig { admin: self.admin.pubkey(), config: self.config }, ix::SetPaused { paused });
        let a = self.admin.insecure_clone();
        self.send(&[i], &[&a]).unwrap();
    }
}

fn assert_err(r: Result<(), String>, needle: &str) {
    let e = r.expect_err(&format!("expected failure containing {needle}"));
    assert!(e.contains(needle), "expected '{needle}' in:\n{e}");
}

// ---------------------------------------------------------------- setup & admin

#[test]
fn only_upgrade_authority_can_initialize() {
    let mut env = Env::new();
    let attacker = Keypair::new();
    env.svm.airdrop(&attacker.pubkey(), 10_000_000_000).unwrap();
    let i = env.init_ix(&attacker.pubkey());
    assert_err(env.send(&[i], &[&attacker]), "Unauthorized");

    env.initialize();
    // can't initialize twice
    let i = env.init_ix(&env.admin.pubkey());
    let admin = env.admin.insecure_clone();
    assert!(env.send(&[i], &[&admin]).is_err());
}

#[test]
fn only_admin_can_create_markets_and_params_are_validated() {
    let mut env = Env::new();
    env.initialize();
    let attacker = Keypair::new();
    env.svm.airdrop(&attacker.pubkey(), 10_000_000_000).unwrap();
    let i = env.create_market_ix(&attacker.pubkey(), 0, params(), 10 * P);
    assert_err(env.send(&[i], &[&attacker]), "Unauthorized");

    let admin = env.admin.insecure_clone();
    // maintenance margin above initial margin
    let bad = MarketParams { maint_margin_bps: 1_500, ..params() };
    let i = env.create_market_ix(&admin.pubkey(), 0, bad, 10 * P);
    assert_err(env.send(&[i], &[&admin]), "InvalidParams");
    // leverage over the hard cap
    let bad = MarketParams { max_leverage: 100, maint_margin_bps: 50, ..params() };
    let i = env.create_market_ix(&admin.pubkey(), 0, bad, 10 * P);
    assert_err(env.send(&[i], &[&admin]), "InvalidParams");

    let i = env.create_market_ix(&admin.pubkey(), 0, params(), 10 * P);
    env.send(&[i], &[&admin]).unwrap();
    assert_eq!(env.market_state(0).index_price, 10 * P);
}

// ---------------------------------------------------------------- faucet

#[test]
fn faucet_once_per_cooldown() {
    let mut env = Env::ready();
    let u = env.user();
    assert_eq!(env.balance(&u.pubkey()), FAUCET);
    assert_err(env.claim(&u), "FaucetCooldown");
    env.set_time(START + DAY - 1);
    assert_err(env.claim(&u), "FaucetCooldown");
    env.set_time(START + DAY);
    env.claim(&u).unwrap();
    assert_eq!(env.balance(&u.pubkey()), 2 * FAUCET);
}

// ---------------------------------------------------------------- oracle

#[test]
fn only_oracle_can_update_and_moves_are_capped() {
    let mut env = Env::ready();
    let attacker = env.user();
    assert_err(env.update_index(&attacker, 11 * P), "NotOracle");
    let o = env.oracle.insecure_clone();
    assert_err(env.update_index(&o, 0), "InvalidPrice");
    // +25% in one update is over the 20% limit (e.g. a decimals bug)
    assert_err(env.update_index(&o, 12_500_000), "PriceMoveTooLarge");
    env.update_index(&o, 12 * P).unwrap();
    assert_eq!(env.market_state(0).index_price, 12 * P);
}

// ---------------------------------------------------------------- trading

#[test]
fn long_profit_round_trip() {
    let mut env = Env::ready();
    let u = env.user();
    // 1,000 units long at ~$10 = $10k notional with $2k collateral (5x)
    env.open(&u, (1_000 * P) as i64, 2_000 * P, 11 * P).unwrap();
    let pos = env.position(0, &u.pubkey()).unwrap();
    assert_eq!(pos.size, (1_000 * P) as i64);
    // premium: index * (0 + 1000)/(2 * 1M) = +0.05%
    assert_eq!(pos.entry_price, 10_005_000);
    // fee 0.1% of $10,005 = $10.005
    assert_eq!(pos.collateral, 2_000 * P - 10_005_000);
    assert_eq!(env.market_state(0).long_oi, 1_000 * P);

    env.oracle_set(11 * P);
    env.close(&u, 10 * P).unwrap();
    assert!(env.position(0, &u.pubkey()).is_none(), "position account closed");
    assert_eq!(env.market_state(0).long_oi, 0);
    // PnL ~ +$995 (11.0055 exit - 10.005 entry) minus fees ~$21
    let bal = env.balance(&u.pubkey()) as i64;
    let profit = bal - FAUCET as i64;
    assert!(profit > 970 * P as i64 && profit < 1_000 * P as i64, "profit {profit}");
}

#[test]
fn short_profits_when_index_falls() {
    let mut env = Env::ready();
    let u = env.user();
    env.open(&u, -((1_000 * P) as i64), 2_000 * P, 9 * P).unwrap();
    env.oracle_set(9 * P);
    env.close(&u, 10 * P).unwrap();
    assert!(env.balance(&u.pubkey()) > FAUCET + 950 * P);
}

#[test]
fn leverage_slippage_direction_and_size_checks() {
    let mut env = Env::ready();
    let u = env.user();
    // 11x leverage on a 10x market
    assert_err(env.open(&u, (1_000 * P) as i64, 900 * P, 11 * P), "InsufficientMargin");
    // limit below the fill price
    assert_err(env.open(&u, (1_000 * P) as i64, 2_000 * P, 10 * P), "Slippage");
    assert_err(env.open(&u, 0, 2_000 * P, 11 * P), "ZeroSize");
    // more collateral than the wallet holds
    assert!(env.open(&u, (1_000 * P) as i64, FAUCET + 1, 11 * P).is_err());
    env.open(&u, (1_000 * P) as i64, 2_000 * P, 11 * P).unwrap();
    // can't flip with open; must close
    assert_err(env.open(&u, -((10 * P) as i64), 0, 1), "WrongDirection");
    // adding in the same direction averages the entry
    env.open(&u, (1_000 * P) as i64, 2_000 * P, 11 * P).unwrap();
    assert_eq!(env.position(0, &u.pubkey()).unwrap().size, (2_000 * P) as i64);
}

#[test]
fn open_interest_cap() {
    let mut env = Env::ready();
    let u = env.user();
    // cap is 500k units; this is 500,001
    assert_err(env.open(&u, (500_001 * P) as i64, FAUCET, 20 * P), "OpenInterestCap");
}

#[test]
fn stale_price_blocks_trading() {
    let mut env = Env::ready();
    let u = env.user();
    env.set_time(START + 901);
    assert_err(env.open(&u, (100 * P) as i64, 500 * P, 11 * P), "StalePrice");
    env.oracle_set(10 * P);
    env.open(&u, (100 * P) as i64, 500 * P, 11 * P).unwrap();
}

#[test]
fn cannot_touch_someone_elses_position() {
    let mut env = Env::ready();
    let victim = env.user();
    let attacker = env.user();
    env.open(&victim, (1_000 * P) as i64, 2_000 * P, 11 * P).unwrap();

    // attacker passes the victim's position with their own signature
    let mut i = env.ix(
        acc::ClosePosition {
            owner: attacker.pubkey(),
            config: env.config,
            market: env.market(0),
            position: env.position_key(0, &victim.pubkey()),
            mint: env.mint,
            vault: env.vault,
            owner_token: env.ata(&attacker.pubkey()),
            token_program: anchor_spl::token::ID,
        },
        ix::ClosePosition { acceptable_price: 0 },
    );
    assert!(env.send(&[i.clone()], &[&attacker]).is_err());

    // attacker withdraws victim's collateral into their own account
    i = env.collateral_ix(&attacker.pubkey(), ix::WithdrawCollateral { amount: P });
    i.accounts[3].pubkey = env.position_key(0, &victim.pubkey());
    assert!(env.send(&[i], &[&attacker]).is_err());

    // attacker sends payout to a token account they own while impersonating the vault
    let fake_vault = env.ata(&attacker.pubkey());
    let mut i = env.collateral_ix(&victim.pubkey(), ix::WithdrawCollateral { amount: P });
    i.accounts[5].pubkey = fake_vault;
    assert!(env.send(&[i], &[&victim]).is_err());

    assert_eq!(env.position(0, &victim.pubkey()).unwrap().size, (1_000 * P) as i64);
}

#[test]
fn collateral_withdrawals_respect_margin() {
    let mut env = Env::ready();
    let u = env.user();
    env.open(&u, (1_000 * P) as i64, 2_000 * P, 11 * P).unwrap();
    // needs ~$1,000 for 10x; withdrawing $1,500 leaves too little
    let i = env.collateral_ix(&u.pubkey(), ix::WithdrawCollateral { amount: 1_500 * P });
    assert_err(env.send(&[i], &[&u]), "InsufficientMargin");
    let i = env.collateral_ix(&u.pubkey(), ix::WithdrawCollateral { amount: 500 * P });
    env.send(&[i], &[&u]).unwrap();
    let i = env.collateral_ix(&u.pubkey(), ix::DepositCollateral { amount: 100 * P });
    env.send(&[i], &[&u]).unwrap();
}

#[test]
fn funding_flows_from_crowded_side() {
    let mut env = Env::ready();
    let long = env.user();
    let short = env.user();
    // 8,000 long vs 1,000 short: skew is long, so longs pay shorts
    env.open(&long, (8_000 * P) as i64, 9_000 * P, 11 * P).unwrap();
    env.open(&short, -((1_000 * P) as i64), 2_000 * P, 9 * P).unwrap();

    env.set_time(START + DAY);
    env.oracle_set(10 * P);
    let m = env.market_state(0);
    // rate = 7,000 / 1,000,000 * 10%/day = 0.07%/day; on a $10 index for one day = $0.007/unit
    assert_eq!(m.funding_rate, 700);
    assert_eq!(m.cumulative_funding, 7_000);

    let l = env.position(0, &long.pubkey()).unwrap();
    let s = env.position(0, &short.pubkey()).unwrap();
    let owed = |p: &Position| long_tail_perps::math::funding_owed(p.size, m.cumulative_funding, p.last_cumulative_funding).unwrap();
    assert_eq!(owed(&l), 56 * P as i128, "long pays $56");
    assert_eq!(owed(&s), -7 * P as i128, "short receives $7");
}

#[test]
fn liquidation() {
    let mut env = Env::ready();
    let trader = env.user();
    let keeper = env.user();
    // 1,000 units at $10 with $1,200 collateral (~8.3x)
    env.open(&trader, (1_000 * P) as i64, 1_200 * P, 11 * P).unwrap();
    assert_err(env.liquidate(&keeper, &trader.pubkey()), "NotLiquidatable");

    // index falls to $9.30: equity ~ 1190 - 705 = 485 > maint (465)? not yet
    env.oracle_set(9_300_000);
    assert_err(env.liquidate(&keeper, &trader.pubkey()), "NotLiquidatable");
    // $9.20: equity ~ 385 < maint 460
    env.oracle_set(9_200_000);
    let before = env.balance(&keeper.pubkey());
    env.liquidate(&keeper, &trader.pubkey()).unwrap();
    let reward = env.balance(&keeper.pubkey()) - before;
    assert_eq!(reward, 92 * P, "1% of $9,200 notional");
    assert!(env.position(0, &trader.pubkey()).is_none());
    assert_eq!(env.market_state(0).long_oi, 0);
}

#[test]
fn pause_blocks_risky_actions_but_not_deposits() {
    let mut env = Env::ready();
    let u = env.user();
    env.open(&u, (100 * P) as i64, 500 * P, 11 * P).unwrap();
    env.set_paused(true);
    assert_err(env.open(&u, (100 * P) as i64, 500 * P, 11 * P), "Paused");
    assert_err(env.close(&u, 0), "Paused");
    let i = env.collateral_ix(&u.pubkey(), ix::DepositCollateral { amount: 10 * P });
    env.send(&[i], &[&u]).unwrap();
    env.set_paused(false);
    env.close(&u, 0).unwrap();
    let _ = env.now();
}

#[test]
fn round_trips_cannot_drain_the_vault() {
    let mut env = Env::ready();
    let vault_start = env.token_amount(&env.vault);
    let users: Vec<Keypair> = (0..4).map(|_| env.user()).collect();
    for (i, u) in users.iter().enumerate() {
        let (delta, limit) = if i % 2 == 0 { ((2_000 * P) as i64, 20 * P) } else { (-((2_000 * P) as i64), P) };
        env.open(u, delta, 3_000 * P, limit).unwrap();
    }
    // price wanders and comes back to where it started
    for p in [10_400_000u64, 9_900_000, 10_200_000, 9_700_000, 10_000_000] {
        env.set_time(env.now() + 3_600);
        env.oracle_set(p);
    }
    for (i, u) in users.iter().enumerate() {
        env.close(u, if i % 2 == 0 { 0 } else { 100 * P }).unwrap();
    }
    // balanced book, price unchanged: traders as a group pay fees, the vault never loses
    assert!(env.token_amount(&env.vault) >= vault_start);
    assert_eq!(env.market_state(0).long_oi + env.market_state(0).short_oi, 0);
}

// ---------------------------------------------------------------- token metadata

#[test]
fn admin_sets_and_updates_token_metadata() {
    use anchor_spl::metadata::mpl_token_metadata::{accounts::Metadata, ID as MPL_ID};

    let mut env = Env::ready();
    env.svm.add_program(MPL_ID, include_bytes!("fixtures/mpl_token_metadata.so")).unwrap();
    let metadata = Pubkey::find_program_address(&[b"metadata", MPL_ID.as_ref(), env.mint.as_ref()], &MPL_ID).0;
    let set = |env: &Env, signer: &Pubkey, name: &str, uri: &str| {
        env.ix(
            acc::SetTokenMetadata {
                admin: *signer,
                config: env.config,
                mint: env.mint,
                metadata,
                token_metadata_program: MPL_ID,
                system_program: system_program::ID,
                rent: anchor_lang::prelude::rent::ID,
            },
            ix::SetTokenMetadata { name: name.into(), symbol: "CHIPS".into(), uri: uri.into() },
        )
    };
    let admin = env.admin.insecure_clone();

    // strangers can't name the token
    let stranger = env.user();
    let i = set(&env, &stranger.pubkey(), "Pit Chips", "https://example.com/chips.json");
    assert_err(env.send(&[i], &[&stranger]), "Unauthorized");

    // bad input is rejected before touching Metaplex
    let i = set(&env, &admin.pubkey(), "Pit Chips", "http://example.com/chips.json");
    assert_err(env.send(&[i], &[&admin]), "InvalidParams");
    let i = set(&env, &admin.pubkey(), &"x".repeat(33), "https://example.com/chips.json");
    assert_err(env.send(&[i], &[&admin]), "InvalidParams");

    // create, then update
    let i = set(&env, &admin.pubkey(), "Pit Chips", "https://example.com/a.json");
    env.send(&[i], &[&admin]).unwrap();
    let i = set(&env, &admin.pubkey(), "Pit Chips", "https://example.com/b.json");
    env.send(&[i], &[&admin]).unwrap();

    let m = Metadata::from_bytes(&env.svm.get_account(&metadata).unwrap().data).unwrap();
    assert_eq!(m.mint, env.mint);
    assert_eq!(m.update_authority, env.config);
    assert!(m.is_mutable);
    assert_eq!(m.name.trim_end_matches('\0'), "Pit Chips");
    assert_eq!(m.symbol.trim_end_matches('\0'), "CHIPS");
    assert_eq!(m.uri.trim_end_matches('\0'), "https://example.com/b.json");
}
