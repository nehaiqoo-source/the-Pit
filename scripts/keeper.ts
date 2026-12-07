// Oracle keeper: reads CoinGecko category market caps and pushes them on-chain
// as index prices. Run continuously (npm run keeper) or once (npm run keeper -- --once).
//   RPC_URL, KEEPER_KEYPAIR_JSON (or .keys/keeper.json), COINGECKO_API_KEY
//   KEEPER_INTERVAL  seconds between updates (default 60)
//   KEEPER_DURATION  stop after this many seconds (default: run forever); used by GitHub Actions

import { BN, web3, markets, program, pdas, keeperKeypair, categoryMarketCaps, indexPrice, RPC_URL } from "./lib.ts";
import * as history from "./history.ts";

const once = process.argv.includes("--once");
const BATCH = 6;
const interval = Number(process.env.KEEPER_INTERVAL ?? 60) * 1000;
const deadline = process.env.KEEPER_DURATION ? Date.now() + Number(process.env.KEEPER_DURATION) * 1000 : Infinity;

const keeper = keeperKeypair();
const p = program(keeper);
const k = pdas(p.programId);
console.log(`keeper ${keeper.publicKey} on ${RPC_URL}`);
const hist = await history.load().catch((e) => {
  console.error("history load failed, starting fresh:", e instanceof Error ? e.message : e);
  return history.empty();
});
if (history.canSave) console.log(`history: ${hist.rows.length} rows loaded`);

async function tick() {
  const caps = await categoryMarketCaps();
  const ixs = [];
  const notes: string[] = [];
  const prices = new Map<string, number>();
  for (const m of markets) {
    const cap = caps.get(m.category);
    if (!cap) {
      notes.push(`${m.symbol}: no data, skipped`);
      continue;
    }
    const market = await p.account.market.fetch(k.market(m.id));
    const old = BigInt(market.indexPrice.toString());
    let next = indexPrice(m, cap);
    // The program rejects moves above maxPriceMoveBps per update. Step towards the
    // target instead of failing; the next tick catches up.
    const maxStep = (old * BigInt(market.params.maxPriceMoveBps) * 95n) / 1_000_000n;
    if (next > old + maxStep) next = old + maxStep;
    if (next < old - maxStep) next = old - maxStep;
    ixs.push(await p.methods.updateIndex(new BN(next.toString())).accountsPartial({ oracle: keeper.publicKey, market: k.market(m.id) }).instruction());
    notes.push(`${m.symbol} ${(Number(next) / 1e6).toFixed(4)}`);
    prices.set(m.symbol, Number(next) / 1e6);
  }
  // Several updates per transaction, in batches small enough for the 1232-byte limit.
  const sigs: string[] = [];
  for (let i = 0; i < ixs.length; i += BATCH) {
    sigs.push(await p.provider.sendAndConfirm!(new web3.Transaction().add(...ixs.slice(i, i + BATCH))));
  }
  if (sigs.length) console.log(new Date().toISOString(), notes.join(" · "), sigs.map((x) => x.slice(0, 8)).join(","));
  // A failed save only costs one chart point; keep updating prices.
  if (prices.size && history.record(hist, Math.floor(Date.now() / 1000), prices)) {
    await history.save(hist).catch((e) => console.error("history save failed:", e instanceof Error ? e.message : e));
  }
}

do {
  try {
    await tick();
  } catch (e) {
    // Keep running: a missed tick only makes prices stale, which the program handles.
    console.error(new Date().toISOString(), "tick failed:", e instanceof Error ? e.message : e);
    if (once) process.exit(1);
  }
  if (!once) await new Promise((r) => setTimeout(r, interval));
} while (!once && Date.now() + interval < deadline);
