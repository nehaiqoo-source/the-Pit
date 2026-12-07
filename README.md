# The Pit

**Every narrative fights in the pit.** Go long or short on whole crypto trends: memes, AI, AI agents, Solana memes, DePIN, real-world assets, the dogs vs cats vs frogs meme war, pump.fun, prediction markets, privacy coins and gaming, with up to 10x leverage. Each market's price is a CoinGecko category index, written on-chain by an oracle keeper and settled by a Solana program.

Built for the **Long Tail** hackathon (CoinGecko API × Superteam).

- Live app: https://www.thepits.fun
- Demo video: https://youtu.be/2WJ_3m_vq-k
- Program (devnet): [`3Xn8oQCYSfVSmt6QRfJj1TtJL1JpXvB79od3kxncWZy8`](https://explorer.solana.com/address/3Xn8oQCYSfVSmt6QRfJj1TtJL1JpXvB79od3kxncWZy8?cluster=devnet)

## The idea

Perps on SOL or BTC need sub-second prices, so they use oracles like Pyth. But a lot of what traders actually want to bet on moves slower: *will memes keep pumping? will AI agents come back?* No oracle covers those questions. CoinGecko does, through its category market caps.

The Pit turns those categories into perpetual futures. A perp with funding works like a prediction market that never expires: the side with more open interest pays the other side, so the funding rate shows what the market expects.

| Market | Tracks (CoinGecko category) | Index |
|---|---|---|
| MEME | `meme-token` | market cap in $B |
| AI | `artificial-intelligence` | market cap in $B |
| AGENTS | `ai-agents` | market cap in $100M |
| SOLMEME | `solana-meme-coins` | market cap in $100M |
| DEPIN | `depin` | market cap in $B |
| RWA | `real-world-assets-rwa` | market cap in $10B |
| DOGS | `dog-themed-coins` | market cap in $B |
| CATS | `cat-themed-coins` | market cap in $10M |
| FROGS | `frog-themed-coins` | market cap in $100M |
| PUMP | `pump-fun` | market cap in $100M |
| PREDICT | `prediction-markets` | market cap in $100M |
| PRIVACY | `privacy-coins` | market cap in $B |
| GAMING | `gaming` | market cap in $100M |

Everything settles in **Chips** (symbol `CHIPS`), play money minted by the program on devnet. Any wallet can grab 10,000 chips once a day from the on-chain faucet. Chips have on-chain Metaplex metadata (name, symbol, logo), so wallets show them by name instead of as an unknown token.

## How CoinGecko API is used

| Endpoint | Used for |
|---|---|
| `GET /coins/categories` | Oracle: category market caps become on-chain index prices (keeper, every minute locally / every 3 min on GitHub Actions) |
| `GET /coins/categories` | App: each market's live market cap, 24h change and its top 3 coins' icons (server route, key stays private) |
| `GET /coins/categories` | Setup: initial price of each market |

## How Solana is used

An Anchor program (`programs/long-tail-perps`) holds all funds and enforces every rule:

- **Chips mint and vault** are PDAs owned by the program. Only the program can mint; payouts come from the vault.
- **Positions** are PDAs keyed by (market, owner), so a wallet can only ever touch its own position.
- **Pricing (oracle-priced, skew-based):** trades fill at the index plus a premium of `skew / skew_scale`, averaged over the trade so splitting orders doesn't help, capped at 10%.
- **Funding:** the crowded side pays the other, `rate = skew / skew_scale × max_rate`, accrued continuously.
- **Margin:** up to 10x initial, 5% maintenance. Anyone can liquidate an unhealthy position at the index price and earn 1% of its notional.
- **Faucet:** 10,000 chips per wallet per cooldown (1 day by default), tracked in a per-wallet PDA.

## Security

The program was written for safety first and is covered by 23 tests (`cargo test`), including attack cases:

- `initialize` can only be called by the program's **upgrade authority**, so nobody can front-run the deploy and become admin.
- Only the configured **oracle key** can update prices, and a single update can't move a price more than 15% (a guard against keeper bugs such as wrong decimals).
- Trading stops if the index is **stale** (older than 2 hours; GitHub Actions cron runs can lag, and `npm run set-staleness` changes it).
- All math is **checked i128**; every rounding goes against the trader, so rounding can't be farmed.
- Position, vault, mint and token accounts are verified with PDA seeds and `has_one` constraints. Tests try closing someone else's position, withdrawing their margin and swapping in a fake vault; all fail.
- Admin can **pause** trading; adding margin stays allowed while paused, because it only makes positions safer.
- Only the admin can set the chips token's name and logo (`set_token_metadata`); the config PDA signs as Metaplex update authority, and the URI must be https.
- Market parameters are validated (leverage ≤ 20x, maintenance margin below initial margin, fees ≤ 1%).

Known limitations (it's a hackathon testnet app):

- The oracle is a single trusted keeper. The price-move cap, staleness check, key rotation (`set_oracle_authority`) and pause limit the damage, but don't remove the trust.
- CoinGecko updates categories every few minutes. Someone who sees an update before the keeper posts it could trade ahead of it. Fees and the premium make this less profitable, and with test money there's nothing to steal.
- One wallet per faucet claim can be bypassed with many wallets. That only affects the leaderboard, not other users' funds.
- Bad debt (a position that falls below zero before liquidation) is absorbed by the vault.
- The public devnet airdrop is closed, so `/api/gas` sends wallets with no SOL 0.02 devnet SOL from a sponsor wallet (once per wallet and IP per day, hourly cap, reserve kept). Many wallets and IPs could still drain it; it's devnet SOL, so the fix is a top-up.

## Run it locally

Requirements: Rust, Solana CLI, Anchor 1.x, Node 24+, a CoinGecko API key (paid plan).

```bash
npm install
cp .env.example .env.local                  # add COINGECKO_API_KEY
anchor build && npm run sync-idl
cargo test -p long-tail-perps               # 23 tests

# local chain with the program, your wallet as upgrade authority
solana-test-validator --reset --upgradeable-program 3Xn8oQCYSfVSmt6QRfJj1TtJL1JpXvB79od3kxncWZy8 \
  target/deploy/long_tail_perps.so ~/.config/solana/id.json

npm run setup                               # initialize, create markets, fund vault
npm run keeper                              # push CoinGecko prices every minute

cd app && npm install
cp .env.example .env.local                  # COINGECKO_API_KEY, NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8899
npm run dev
```

Set `NEXT_PUBLIC_ENABLE_BURNER=1` in `app/.env.local` to get a throwaway test wallet for local testing. On devnet, set `GAS_SPONSOR_KEYPAIR_JSON` (a funded devnet wallet's secret key) so new users can get SOL for fees.

## Deploy to devnet

Devnet runs Agave 4.5, which only accepts new programs built as **SBPFv3**. That needs Solana CLI 4.5 (to upload) and platform-tools v1.57 (to build):

```bash
npm run build:devnet                        # cargo build-sbf --tools-version v1.57 --arch v3
solana program deploy target/deploy/long_tail_perps.so \
  --program-id target/deploy/long_tail_perps-keypair.json --url devnet
RPC_URL=https://api.devnet.solana.com npm run setup
RPC_URL=https://api.devnet.solana.com npm run set-metadata   # chips name, symbol and logo
RPC_URL=https://api.devnet.solana.com npm run smoke    # live end-to-end and attack checks
```

LiteSVM can't run SBPFv3 yet, so `cargo test` runs on the default (v0) build of the same code, and `npm run smoke` repeats the key checks against the deployed v3 program: faucet cooldown, oracle-only price updates, leverage and slippage limits, other wallets can't close or withdraw a position, no fake vault, no liquidation of healthy positions, and a full open/close round trip.

For the keeper, add `COINGECKO_API_KEY` and `KEEPER_KEYPAIR_JSON` (contents of `.keys/keeper.json`) as GitHub Actions secrets; `.github/workflows/keeper.yml` keeps prices fresh.

## Layout

```
programs/long-tail-perps/src/
  math.rs            fixed-point math (unit tested)
  state.rs           Config, Market, Position, FaucetClaim
  instructions/      admin, oracle, faucet, trade
programs/long-tail-perps/tests/perps.rs   LiteSVM integration and attack tests
scripts/             setup, keeper and devnet smoke test (Node)
app/                 Next.js trading app
```

---

Data provided by [CoinGecko API](https://www.coingecko.com/en/api). Test network only, not financial advice.
