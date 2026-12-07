// One-off: rebuild chart history from the keeper's recent devnet transactions
// (RPCs keep only a few hours of them) and merge it into the saved history.
//   node scripts/backfill-history.ts [--out file.json] [--publish]
// --publish saves to the `history` branch (needs GH_TOKEN and GITHUB_REPOSITORY).

import fs from "node:fs";
import bs58 from "bs58";
import { web3, markets, pdas, keeperKeypair, RPC_URL } from "./lib.ts";
import idl from "../app/src/idl/long_tail_perps.json" with { type: "json" };
import * as history from "./history.ts";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const conn = new web3.Connection(RPC_URL, "confirmed");
const programId = new web3.PublicKey(idl.address);
const k = pdas(programId);
const symbolOf = new Map(markets.map((m) => [k.market(m.id).toBase58(), m.symbol]));
const disc = Buffer.from(idl.instructions.find((i) => i.name === "update_index")!.discriminator);
const keeper = keeperKeypair().publicKey;

// Every keeper signature the RPC still has, newest first.
const sigs: web3.ConfirmedSignatureInfo[] = [];
for (let before: string | undefined; ; ) {
  const page = await conn.getSignaturesForAddress(keeper, { before, limit: 1000 });
  sigs.push(...page.filter((s) => !s.err));
  if (page.length < 1000) break;
  before = page.at(-1)!.signature;
}
console.log(`${sigs.length} keeper transactions`);

// Read them oldest first; slow enough for public RPC limits.
const points: { t: number; prices: Map<string, number> }[] = [];
for (const [i, s] of sigs.reverse().entries()) {
  let tx: web3.TransactionResponse | null = null;
  for (let attempt = 0; attempt < 5 && !tx; attempt++) {
    tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 }).catch(() => null) as web3.TransactionResponse | null;
    if (!tx) await sleep(2000 * (attempt + 1));
  }
  if (!tx) continue;
  const keys = tx.transaction.message.accountKeys;
  const prices = new Map<string, number>();
  for (const ix of tx.transaction.message.instructions) {
    if (!keys[ix.programIdIndex].equals(programId)) continue;
    const data = Buffer.from(bs58.decode(ix.data));
    if (!data.subarray(0, 8).equals(disc)) continue;
    const sym = symbolOf.get(keys[ix.accounts[2]].toBase58());
    if (sym) prices.set(sym, Number(data.readBigUInt64LE(8)) / 1e6);
  }
  if (prices.size) points.push({ t: tx.blockTime ?? s.blockTime ?? 0, prices });
  if (i % 50 === 0) console.log(`${i}/${sigs.length}`);
  await sleep(300);
}

// One tick is split over several transactions: merge those a few seconds apart.
const ticks: { t: number; prices: Map<string, number> }[] = [];
for (const p of points) {
  const last = ticks.at(-1);
  if (last && p.t - last.t < 60) for (const [s, v] of p.prices) last.prices.set(s, v);
  else ticks.push({ t: p.t, prices: new Map(p.prices) });
}

const saved = await history.load();
const firstSaved = (saved.rows[0]?.[0] as number | undefined) ?? Infinity;
const h = history.empty();
for (const t of ticks) if (t.t < firstSaved - history.STEP / 2) history.record(h, t.t, t.prices);
h.rows.push(...saved.rows);
console.log(`${h.rows.length} rows (${h.rows.length - saved.rows.length} from backfill)`);

const out = arg("--out");
if (out) fs.writeFileSync(out, JSON.stringify(h));
if (process.argv.includes("--publish")) {
  await history.save(h);
  console.log("saved to the history branch");
}
