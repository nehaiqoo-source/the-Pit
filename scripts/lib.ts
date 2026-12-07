// Shared helpers for the setup and keeper scripts (Node, run with type stripping).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import anchor from "@anchor-lang/core";
import type { LongTailPerps } from "../app/src/idl/long_tail_perps.ts";
import idl from "../app/src/idl/long_tail_perps.json" with { type: "json" };
import markets from "../app/src/markets.json" with { type: "json" };

const { AnchorProvider, Program, Wallet, web3 } = anchor;
export const { BN } = anchor;
export { web3, markets };

const ROOT = path.resolve(import.meta.dirname, "..");

export type MarketDef = (typeof markets)[number];

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
export const isLocal = RPC_URL.includes("127.0.0.1") || RPC_URL.includes("localhost");

export function loadKeypair(file: string): anchor.web3.Keypair {
  const p = file.replace(/^~/, os.homedir());
  return web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
}

/** Keeper key lives in .keys/ (gitignored). Created on first use, readable only by you. */
export function keeperKeypair(): anchor.web3.Keypair {
  if (process.env.KEEPER_KEYPAIR_JSON) {
    return web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.KEEPER_KEYPAIR_JSON)));
  }
  const file = path.join(ROOT, ".keys/keeper.json");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(Array.from(web3.Keypair.generate().secretKey)), { mode: 0o600 });
  }
  return loadKeypair(file);
}

export function program(signer: anchor.web3.Keypair) {
  const connection = new web3.Connection(RPC_URL, "confirmed");
  const provider = new AnchorProvider(connection, new Wallet(signer), { commitment: "confirmed" });
  return new Program<LongTailPerps>(idl, provider);
}

const seed = (s: string) => Buffer.from(s);
export function pdas(programId: anchor.web3.PublicKey) {
  const find = (...seeds: Buffer[]) => web3.PublicKey.findProgramAddressSync(seeds, programId)[0];
  const u16 = (n: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n);
    return b;
  };
  return {
    config: find(seed("config")),
    mint: find(seed("pusdc")),
    vault: find(seed("vault")),
    market: (id: number) => find(seed("market"), u16(id)),
  };
}

export function symbolBytes(s: string): number[] {
  const b = Buffer.alloc(16);
  b.write(s, "ascii");
  return Array.from(b);
}

/** One CoinGecko call for all category market caps. */
export async function categoryMarketCaps(): Promise<Map<string, number>> {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new Error("COINGECKO_API_KEY is not set");
  const res = await fetch("https://pro-api.coingecko.com/api/v3/coins/categories", {
    headers: { "x-cg-pro-api-key": key, accept: "application/json" },
  });
  if (!res.ok) throw new Error(`CoinGecko categories: HTTP ${res.status}`);
  const rows = (await res.json()) as { id: string; market_cap: number | null }[];
  return new Map(rows.filter((r) => r.market_cap && r.market_cap > 0).map((r) => [r.id, r.market_cap!]));
}

/** Index price with 6 decimals: market cap / divisor. */
export function indexPrice(m: MarketDef, marketCap: number): bigint {
  return BigInt(Math.round((marketCap / m.divisor) * 1e6));
}
