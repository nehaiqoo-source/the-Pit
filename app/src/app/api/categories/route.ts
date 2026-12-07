// CoinGecko category data for the markets we list. Runs on the server so the API key stays private.
import { NextResponse } from "next/server";
import markets from "@/markets.json";

export const revalidate = 60;

interface Category {
  id: string;
  market_cap: number | null;
  market_cap_change_24h: number | null;
  volume_24h: number | null;
  top_3_coins: string[];
  updated_at: string | null;
}

export async function GET() {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return NextResponse.json({ error: "missing api key" }, { status: 500 });
  const res = await fetch("https://pro-api.coingecko.com/api/v3/coins/categories", {
    headers: { "x-cg-pro-api-key": key, accept: "application/json" },
    next: { revalidate: 60 },
  });
  if (!res.ok) return NextResponse.json({ error: `coingecko ${res.status}` }, { status: 502 });
  const rows = (await res.json()) as Category[];
  const wanted = new Set(markets.map((m) => m.category));
  const out = Object.fromEntries(
    rows
      .filter((r) => wanted.has(r.id))
      .map((r) => [
        r.id,
        {
          marketCap: r.market_cap,
          change24h: r.market_cap_change_24h,
          volume24h: r.volume_24h,
          top3: (r.top_3_coins ?? []).filter((u) => /^https:\/\/(coin-images|assets)\.coingecko\.com\//.test(u)).slice(0, 3),
          updatedAt: r.updated_at,
        },
      ]),
  );
  return NextResponse.json(out);
}
