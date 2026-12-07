// End-to-end smoke test against a live cluster (used for devnet, where the
// SBPFv3 build can't run in LiteSVM). Uses throwaway wallets funded by the admin.
//   RPC_URL=https://api.devnet.solana.com npm run smoke

import { BN, web3, program, pdas, loadKeypair, keeperKeypair, RPC_URL } from "./lib.ts";

const admin = loadKeypair(process.env.ADMIN_KEYPAIR ?? "~/.config/solana/id.json");
const conn = new web3.Connection(RPC_URL, "confirmed");
const TOKEN = new web3.PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = new web3.PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const k = pdas(program(admin).programId);
const ata = (o: web3.PublicKey) => web3.PublicKey.findProgramAddressSync([o.toBuffer(), TOKEN.toBuffer(), k.mint.toBuffer()], ATA)[0];
const pos = (m: web3.PublicKey, o: web3.PublicKey) =>
  web3.PublicKey.findProgramAddressSync([Buffer.from("position"), m.toBuffer(), o.toBuffer()], program(admin).programId)[0];
const usdc = async (o: web3.PublicKey) => Number((await conn.getTokenAccountBalance(ata(o))).value.amount) / 1e6;

let failures = 0;
async function step(name: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
  }
}
async function rejects(name: string, expected: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    failures++;
    console.log(`  FAIL ${name}: should have been rejected`);
  } catch (e) {
    const msg = String((e as { error?: { errorCode?: { code?: string } } })?.error?.errorCode?.code ?? (e as Error).message);
    if (msg.includes(expected)) console.log(`  ok   ${name} (rejected: ${expected})`);
    else {
      failures++;
      console.log(`  FAIL ${name}: rejected for the wrong reason: ${msg.split("\n")[0]}`);
    }
  }
}

async function fund(kp: web3.Keypair) {
  const tx = new web3.Transaction().add(
    web3.SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: kp.publicKey, lamports: 0.03 * web3.LAMPORTS_PER_SOL }),
  );
  await web3.sendAndConfirmTransaction(conn, tx, [admin]);
}

console.log(`smoke test on ${RPC_URL}`);
const trader = web3.Keypair.generate();
const attacker = web3.Keypair.generate();
await fund(trader);
await fund(attacker);
const pt = program(trader);
const pa = program(attacker);
const market = k.market(0);

// oracle: push a fresh price so trading isn't blocked by staleness
const keeper = keeperKeypair();
const mk = await program(keeper).account.market.fetch(market);
await step("keeper updates the index", () => program(keeper).methods.updateIndex(mk.indexPrice).accountsPartial({ oracle: keeper.publicKey, market }).rpc());
await rejects("random wallet can't update the index", "NotOracle", () =>
  pa.methods.updateIndex(new BN(1_000_000)).accountsPartial({ oracle: attacker.publicKey, market }).rpc(),
);

// faucet
for (const [p, w] of [[pt, trader], [pa, attacker]] as const) {
  await step(`faucet pays ${w === trader ? "trader" : "attacker"}`, () => p.methods.claimFaucet().accountsPartial({ user: w.publicKey, userToken: ata(w.publicKey) }).rpc());
}
console.log(`  trader balance ${await usdc(trader.publicKey)} chips`);
await rejects("second faucet claim is blocked", "FaucetCooldown", () =>
  pt.methods.claimFaucet().accountsPartial({ user: trader.publicKey, userToken: ata(trader.publicKey) }).rpc(),
);

// trading
const index = Number((await pt.account.market.fetch(market)).indexPrice.toString());
const units = Math.round((1500 / (index / 1e6)) * 1e6); // ~$1,500 notional
await rejects("11x leverage is rejected", "InsufficientMargin", () =>
  pt.methods.openPosition(new BN(units * 10), new BN(1_400_000_000), new BN(Math.round(index * 1.05)))
    .accountsPartial({ owner: trader.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(trader.publicKey) }).rpc(),
);
await rejects("bad slippage limit is rejected", "Slippage", () =>
  pt.methods.openPosition(new BN(units), new BN(500_000_000), new BN(index - 1))
    .accountsPartial({ owner: trader.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(trader.publicKey) }).rpc(),
);
await step("open 3x long", () =>
  pt.methods.openPosition(new BN(units), new BN(500_000_000), new BN(Math.round(index * 1.01)))
    .accountsPartial({ owner: trader.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(trader.publicKey) }).rpc(),
);
const p = await pt.account.position.fetch(pos(market, trader.publicKey));
console.log(`  position size ${Number(p.size.toString()) / 1e6} units @ ${Number(p.entryPrice.toString()) / 1e6}, margin ${Number(p.collateral.toString()) / 1e6}`);

// attacks on someone else's position
await rejects("attacker can't close trader's position", "ConstraintSeeds", () =>
  pa.methods.closePosition(new BN(0))
    .accountsPartial({ owner: attacker.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(attacker.publicKey) }).rpc(),
);
await rejects("attacker can't withdraw trader's margin", "ConstraintSeeds", () =>
  pa.methods.withdrawCollateral(new BN(1_000_000))
    .accountsPartial({ owner: attacker.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(attacker.publicKey) }).rpc(),
);
await rejects("payout can't go to a fake vault", "ConstraintHasOne", () =>
  pt.methods.withdrawCollateral(new BN(1_000_000))
    .accountsPartial({ owner: trader.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(trader.publicKey), vault: ata(attacker.publicKey) }).rpc(),
);
await rejects("healthy position can't be liquidated", "NotLiquidatable", () =>
  pa.methods.liquidate()
    .accountsPartial({ liquidator: attacker.publicKey, market, position: pos(market, trader.publicKey), owner: trader.publicKey, liquidatorToken: ata(attacker.publicKey) }).rpc(),
);

await step("add margin", () =>
  pt.methods.depositCollateral(new BN(100_000_000))
    .accountsPartial({ owner: trader.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(trader.publicKey) }).rpc(),
);
await step("close position", () =>
  pt.methods.closePosition(new BN(Math.round(index * 0.99)))
    .accountsPartial({ owner: trader.publicKey, market, position: pos(market, trader.publicKey), ownerToken: ata(trader.publicKey) }).rpc(),
);
const after = await usdc(trader.publicKey);
console.log(`  trader balance after round trip ${after} chips (fees and premium only)`);
if (after < 9_990 || after > 10_000) {
  failures++;
  console.log("  FAIL unexpected balance after round trip");
}
const closed = await conn.getAccountInfo(pos(market, trader.publicKey));
if (closed) {
  failures++;
  console.log("  FAIL position account should be closed");
} else console.log("  ok   position account closed and rent refunded");

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
