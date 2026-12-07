// Index price history for the charts. The keeper saves a row every few minutes to
// history.json on the repo's `history` branch (see scripts/history.ts).
import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import markets from "@/markets.json";

export const revalidate = 120;

const URL =
  process.env.HISTORY_URL ?? "https://raw.githubusercontent.com/nehaiqoo-source/the-Pit/history/history.json";

interface Saved {
  symbols: string[];
  rows: (number | null)[][];
}

async function loadSaved(): Promise<Saved | null> {
  // For local testing: HISTORY_FILE points at a history.json on disk.
  if (process.env.HISTORY_FILE) return JSON.parse(await readFile(process.env.HISTORY_FILE, "utf8"));
  const res = await fetch(URL, { next: { revalidate: 120 } });
  return res.ok ? res.json() : null;
}

/** { [symbol]: [[unix seconds, index], ...] } */
export async function GET() {
  const saved = await loadSaved().catch(() => null);
  const out: Record<string, [number, number][]> = Object.fromEntries(markets.map((m) => [m.symbol, []]));
  if (saved) {
    for (const [col, sym] of saved.symbols.entries()) {
      if (!out[sym]) continue;
      for (const r of saved.rows) {
        const v = r[col + 1];
        if (typeof v === "number" && typeof r[0] === "number") out[sym].push([r[0], v]);
      }
    }
  }
  return NextResponse.json(out);
}
