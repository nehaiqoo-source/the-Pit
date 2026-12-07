// One-time (idempotent) exchange setup: initialize, create markets, fund the vault.
// Run as the program's upgrade authority:  npm run setup
//   RPC_URL           cluster (default: local validator)
//   ADMIN_KEYPAIR     default ~/.config/solana/id.json
//   FAUCET_COOLDOWN   seconds between faucet claims per wallet (default 86400 = 1 day)

import { BN, web3, markets, program, pdas, loadKeypair, keeperKeypair, symbolBytes, categoryMarketCaps, indexPrice, RPC_URL, isLocal } from "./lib.ts";

const FAUCET_AMOUNT = new BN(10_000_000_000); // 10,000 chips
const FAUCET_COOLDOWN = new BN(Number(process.env.FAUCET_COOLDOWN ?? 86_400));
const VAULT_TARGET = 10_000_000n * 1_000_000n; // keep 10M chips in the vault for payouts

const PARAMS = {
  skewScale: new BN("1000000000000"), // 1M units
  maxFundingRate: new BN(50_000), // 5%/day at full skew
  maxLeverage: 10,
  maintMarginBps: 500,
  takerFeeBps: 10,
  liquidationFeeBps: 100,
  maxStaleness: new BN(7_200), // trading pauses if the keeper is silent for 2 hours (GitHub cron can lag)
  maxPriceMoveBps: 1_500,
  maxOi: new BN("2000000000000"), // 2M units per side
};

const admin = loadKeypair(process.env.ADMIN_KEYPAIR ?? "~/.config/solana/id.json");
const keeper = keeperKeypair();
const p = program(admin);
const conn = p.provider.connection;
const k = pdas(p.programId);

console.log(`cluster ${RPC_URL}\nprogram ${p.programId}\nadmin   ${admin.publicKey}\nkeeper  ${keeper.publicKey}`);

// 1. Initialize
if (!(await conn.getAccountInfo(k.config))) {
  const programData = web3.PublicKey.findProgramAddressSync(
    [p.programId.toBuffer()],
    new web3.PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
  )[0];
  const sig = await p.methods
    .initialize(keeper.publicKey, FAUCET_AMOUNT, FAUCET_COOLDOWN)
    .accountsPartial({ admin: admin.publicKey, programData })
    .rpc();
  console.log("initialized", sig);
} else {
  console.log("already initialized");
}

// 2. Markets, priced from CoinGecko at creation
const caps = await categoryMarketCaps();
for (const m of markets) {
  const key = k.market(m.id);
  if (await conn.getAccountInfo(key)) {
    console.log(`market ${m.symbol} exists`);
    continue;
  }
  const config = await p.account.config.fetch(k.config);
  if (config.marketCount !== m.id) throw new Error(`next market id is ${config.marketCount}, expected ${m.id} for ${m.symbol}`);
  const cap = caps.get(m.category);
  if (!cap) throw new Error(`no CoinGecko market cap for ${m.category}`);
  const price = indexPrice(m, cap);
  const sig = await p.methods
    .createMarket(symbolBytes(m.symbol), PARAMS, new BN(price.toString()))
    .accountsPartial({ admin: admin.publicKey, market: key })
    .rpc();
  console.log(`created ${m.symbol} at ${Number(price) / 1e6}`, sig);
}

// 3. Vault liquidity
const vault = await conn.getTokenAccountBalance(k.vault);
const have = BigInt(vault.value.amount);
if (have < VAULT_TARGET) {
  const sig = await p.methods.fundVault(new BN((VAULT_TARGET - have).toString())).accountsPartial({ admin: admin.publicKey }).rpc();
  console.log(`vault topped up to ${VAULT_TARGET / 1_000_000n} chips`, sig);
}

// 4. Keeper needs a little SOL for fees
const keeperBal = await conn.getBalance(keeper.publicKey);
if (keeperBal < 0.05 * web3.LAMPORTS_PER_SOL) {
  if (isLocal) {
    await conn.confirmTransaction(await conn.requestAirdrop(keeper.publicKey, web3.LAMPORTS_PER_SOL));
  } else {
    const tx = new web3.Transaction().add(
      web3.SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: keeper.publicKey, lamports: 0.2 * web3.LAMPORTS_PER_SOL }),
    );
    await web3.sendAndConfirmTransaction(conn, tx, [admin]);
  }
  console.log("funded keeper");
}
console.log("setup done");
