// Client for The Pit (long_tail_perps program), plus a float mirror of the on-chain
// math for previews. The program is the source of truth; these numbers are estimates.

import { AnchorProvider, BN, Program } from "@anchor-lang/core";
import { Connection, PublicKey, type Transaction, type VersionedTransaction } from "@solana/web3.js";
import idl from "@/idl/long_tail_perps.json";
import type { LongTailPerps } from "@/idl/long_tail_perps.ts";
import marketDefs from "@/markets.json";

export const PROGRAM_ID = new PublicKey(idl.address);
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com";
export const CLUSTER = process.env.NEXT_PUBLIC_CLUSTER ?? "devnet";
export const SCALE = 1e6;
export const SLIPPAGE = 0.005; // 0.5% worst-case fill vs. preview

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

export type MarketDef = (typeof marketDefs)[number];
export const MARKET_DEFS = marketDefs;

const find = (...seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const u16 = (n: number) => Buffer.from([n & 0xff, n >> 8]);

export const PDA = {
  config: find(Buffer.from("config")),
  mint: find(Buffer.from("pusdc")),
  vault: find(Buffer.from("vault")),
  market: (id: number) => find(Buffer.from("market"), u16(id)),
  position: (market: PublicKey, owner: PublicKey) => find(Buffer.from("position"), market.toBuffer(), owner.toBuffer()),
  faucet: (owner: PublicKey) => find(Buffer.from("faucet"), owner.toBuffer()),
};

export function ata(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), PDA.mint.toBuffer()], ATA_PROGRAM)[0];
}

type Wallet = ConstructorParameters<typeof AnchorProvider>[1];

// A wallet that can't sign, for read-only access before the user connects.
const readOnlyWallet = {
  publicKey: PublicKey.default,
  signTransaction: async <T extends Transaction | VersionedTransaction>(): Promise<T> => {
    throw new Error("Connect a wallet first");
  },
  signAllTransactions: async <T extends Transaction | VersionedTransaction>(): Promise<T[]> => {
    throw new Error("Connect a wallet first");
  },
} as unknown as Wallet;

export function getProgram(connection: Connection, wallet?: Omit<Wallet, "payer"> | null) {
  const provider = new AnchorProvider(connection, (wallet as Wallet | null | undefined) ?? readOnlyWallet, { commitment: "confirmed" });
  return new Program<LongTailPerps>(idl as LongTailPerps, provider);
}
export type PerpsProgram = ReturnType<typeof getProgram>;

// ---------------------------------------------------------------- plain-number views

export interface MarketView {
  id: number;
  key: PublicKey;
  def: MarketDef;
  index: number;
  updatedAt: number;
  longOi: number;
  shortOi: number;
  skew: number;
  cumFunding: number; // price units per unit
  fundingRateDay: number; // fraction per day (0.01 = 1%)
  lastFundingTs: number;
  skewScale: number;
  maxFundingRate: number;
  maxLeverage: number;
  maintMargin: number;
  takerFee: number;
  maxStaleness: number;
  maxOi: number;
  active: boolean;
}

export interface PositionView {
  key: PublicKey;
  market: MarketView;
  size: number; // units, signed
  entry: number;
  collateral: number;
  lastCumFunding: number;
}

const n = (b: BN) => Number(b.toString());

export async function fetchMarkets(p: PerpsProgram): Promise<MarketView[]> {
  // Market addresses are PDAs we already know, so one getMultipleAccounts call is enough
  // (public RPCs heavily rate-limit getProgramAccounts).
  const keys = MARKET_DEFS.map((d) => PDA.market(d.id));
  const accounts = await p.account.market.fetchMultiple(keys);
  const rows = accounts.flatMap((account, i) => (account ? [{ publicKey: keys[i], account }] : []));
  return rows
    .map(({ publicKey, account: a }) => {
      const def = MARKET_DEFS.find((d) => d.id === a.id);
      if (!def) return null;
      return {
        id: a.id,
        key: publicKey,
        def,
        index: n(a.indexPrice) / SCALE,
        updatedAt: n(a.indexUpdatedAt),
        longOi: n(a.longOi) / SCALE,
        shortOi: n(a.shortOi) / SCALE,
        skew: (n(a.longOi) - n(a.shortOi)) / SCALE,
        cumFunding: n(a.cumulativeFunding) / SCALE,
        fundingRateDay: n(a.fundingRate) / SCALE,
        lastFundingTs: n(a.lastFundingTs),
        skewScale: n(a.params.skewScale) / SCALE,
        maxFundingRate: n(a.params.maxFundingRate) / SCALE,
        maxLeverage: a.params.maxLeverage,
        maintMargin: a.params.maintMarginBps / 1e4,
        takerFee: a.params.takerFeeBps / 1e4,
        maxStaleness: n(a.params.maxStaleness),
        maxOi: n(a.params.maxOi) / SCALE,
        active: a.active,
      } satisfies MarketView;
    })
    .filter((m): m is MarketView => m !== null)
    .sort((a, b) => a.id - b.id);
}

export async function fetchPositions(p: PerpsProgram, owner: PublicKey, markets: MarketView[]): Promise<PositionView[]> {
  // One position PDA per (market, owner): fetch them all in one call.
  const keys = markets.map((m) => PDA.position(m.key, owner));
  const accounts = await p.account.position.fetchMultiple(keys);
  return accounts.flatMap((a, i) => {
    const market = markets[i];
    const publicKey = keys[i];
    if (!a || a.size.isZero()) return [];
    return [{
      key: publicKey,
      market,
      size: n(a.size) / SCALE,
      entry: n(a.entryPrice) / SCALE,
      collateral: n(a.collateral) / SCALE,
      lastCumFunding: n(a.lastCumulativeFunding) / SCALE,
    }];
  });
}

// ---------------------------------------------------------------- math (mirrors math.rs)

const MAX_PREMIUM = 0.1;

export function currentRateDay(m: MarketView): number {
  const r = (m.skew / m.skewScale) * m.maxFundingRate;
  return Math.max(-m.maxFundingRate, Math.min(m.maxFundingRate, r));
}

/** Cumulative funding projected to `now` at the current skew. */
export function projectedCumFunding(m: MarketView, now: number): number {
  const elapsed = Math.max(0, now - m.lastFundingTs);
  return m.cumFunding + (currentRateDay(m) * m.index * elapsed) / 86_400;
}

export function fillPrice(m: MarketView, delta: number): number {
  const premium = (2 * m.skew + delta) / (2 * m.skewScale);
  return m.index * (1 + Math.max(-MAX_PREMIUM, Math.min(MAX_PREMIUM, premium)));
}

export interface PositionStats {
  pnl: number;
  funding: number; // positive = you pay
  equity: number;
  notional: number;
  leverage: number;
  liqPrice: number | null;
  closeFill: number;
  closeFee: number;
}

export function positionStats(p: PositionView, now: number): PositionStats {
  const m = p.market;
  const funding = p.size * (projectedCumFunding(m, now) - p.lastCumFunding);
  const pnl = p.size * (m.index - p.entry);
  const equity = p.collateral + pnl - funding;
  const notional = Math.abs(p.size) * m.index;
  // equity(P) = maint * |size| * P  =>  P = (size*entry - collateral + funding) / (size - maint*|size|)
  const denom = p.size - m.maintMargin * Math.abs(p.size);
  const liq = (p.size * p.entry - p.collateral + funding) / denom;
  const closeFill = fillPrice(m, -p.size);
  return {
    pnl,
    funding,
    equity,
    notional,
    leverage: equity > 0 ? notional / equity : Infinity,
    liqPrice: liq > 0 ? liq : null,
    closeFill,
    closeFee: Math.abs(p.size) * closeFill * m.takerFee,
  };
}

export interface TradePreview {
  delta: number; // signed units
  fill: number;
  fee: number;
  notional: number;
  liqPrice: number | null;
  ok: boolean;
  reason?: string;
}

export function previewOpen(m: MarketView, side: 1 | -1, collateral: number, leverage: number, existing?: PositionView): TradePreview {
  const notional = collateral * leverage;
  const delta = (side * notional) / m.index;
  const fill = fillPrice(m, delta);
  const fee = Math.abs(delta) * fill * m.takerFee;

  const size = (existing?.size ?? 0) + delta;
  const entry = existing ? (Math.abs(existing.size) * existing.entry + Math.abs(delta) * fill) / Math.abs(size) : fill;
  const coll = (existing?.collateral ?? 0) + collateral - fee;
  const equity = coll + size * (m.index - entry);
  const denom = size - m.maintMargin * Math.abs(size);
  const liq = (size * entry - coll) / denom;

  let reason: string | undefined;
  if (!m.active) reason = "Market is paused";
  else if (existing && Math.sign(existing.size) !== side) reason = `Close your ${existing.size > 0 ? "long" : "short"} first`;
  else if (collateral <= 0) reason = "Enter an amount";
  else if (equity * m.maxLeverage < Math.abs(size) * m.index) reason = "Leverage too high after fees; lower it a little";
  else if ((side > 0 ? m.longOi : m.shortOi) + Math.abs(delta) > m.maxOi) reason = "Open interest cap reached";
  return { delta, fill, fee, notional, liqPrice: liq > 0 ? liq : null, ok: !reason, reason };
}

export const toBN = (x: number) => new BN(Math.round(x * SCALE).toString());

export function errorMessage(e: unknown): string {
  const err = e as { error?: { errorMessage?: string }; message?: string; logs?: string[] };
  if (err?.error?.errorMessage) return err.error.errorMessage;
  const msg = err?.message ?? String(e);
  if (msg.includes("User rejected")) return "Transaction cancelled";
  const custom = msg.match(/Error Message: (.*?)\.?$/m);
  if (custom) return custom[1];
  if (msg.includes("insufficient lamports") || msg.includes("Attempt to debit an account")) return "Not enough SOL for fees";
  return msg.length > 160 ? msg.slice(0, 160) + "…" : msg;
}
