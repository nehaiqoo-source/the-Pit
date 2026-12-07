"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { Logo } from "@/components/Logo";
import { PriceChart, Sparkline, type Point } from "@/components/Chart";
import { useExchange, type CategoryInfo } from "@/lib/useExchange";
import { CLUSTER, currentRateDay, positionStats, previewOpen, type MarketView, type PositionView } from "@/lib/perps";

// The wallet button reads browser state, so render it on the client only.
const WalletButton = dynamic(() => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton), { ssr: false });

const usd = (x: number, d = 2) => (Number.isFinite(x) ? `$${x.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}` : "–");
const big = (x: number | null | undefined) =>
  x == null ? "–" : x >= 1e12 ? `$${(x / 1e12).toFixed(2)}T` : x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : `$${(x / 1e6).toFixed(0)}M`;
const pct = (x: number, d = 2) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}%`;
const signed = (x: number) => (Math.abs(x) < 0.005 ? usd(0) : x > 0 ? `+${usd(x)}` : `-${usd(-x)}`);
const age = (s: number) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`);

export function Exchange() {
  const x = useExchange();
  const [selectedId, setSelectedId] = useState(0);
  const selected = x.markets.find((m) => m.id === selectedId) ?? x.markets[0];

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16">
      <header className="flex flex-wrap items-center gap-3 py-5">
        <h1 className="mr-auto">
          <Logo className="h-14 w-auto text-fg sm:h-16" />
        </h1>
        <span className="rounded-full border border-line px-2.5 py-1 text-xs text-muted">Solana {CLUSTER} · prices by CoinGecko</span>
        {x.owner && <Faucet x={x} />}
        <WalletButton />
      </header>

      {x.notice && (
        <div
          className={`mb-4 flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${x.notice.kind === "ok" ? "border-long/40 text-long" : "border-short/40 text-short"}`}
        >
          <span>
            {x.notice.text}
            {x.notice.sig && <span className="ml-2 font-mono text-xs text-muted">{x.notice.sig.slice(0, 12)}…</span>}
          </span>
          <button onClick={() => x.setNotice(null)} className="text-muted" aria-label="Dismiss">×</button>
        </div>
      )}
      {x.loadError && <p className="mb-4 text-sm text-short">Couldn&apos;t load markets: {x.loadError}</p>}

      <HowToPlay x={x} />

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Markets markets={x.markets} categories={x.categories} history={x.history} now={x.now} selectedId={selected?.id} onSelect={(id) => {
            setSelectedId(id);
            // On phones the trade panel sits below the cards; bring it into view.
            if (window.innerWidth < 1024) document.getElementById("trade")?.scrollIntoView({ behavior: "smooth" });
          }} />
        {selected && <TradePanel key={selected.id} m={selected} x={x} />}
      </div>

      <Positions x={x} />
      <Explainer />
    </div>
  );
}

type X = ReturnType<typeof useExchange>;

function Faucet({ x }: { x: X }) {
  if (x.sol != null && x.sol < 0.005) {
    return (
      <button
        onClick={x.airdropSol}
        disabled={x.busy !== null}
        className="h-10 rounded-[10px] border border-accent px-3 text-sm font-medium disabled:opacity-50"
        title="You need a little SOL to pay network fees"
      >
        {x.busy === "airdrop" ? "Sending SOL…" : "Get free SOL for fees"}
      </button>
    );
  }
  const wait = x.faucet ? x.faucet.nextAt - x.now : 0;
  const label = wait > 0 ? `More chips in ${age(wait)}` : `Grab ${x.faucet?.amount.toLocaleString() ?? "10,000"} chips`;
  return (
    <button
      onClick={x.claimFaucet}
      disabled={wait > 0 || x.busy !== null}
      className="h-10 rounded-[10px] border border-line px-3 text-sm font-medium hover:border-accent disabled:opacity-50"
    >
      {x.busy === "faucet" ? "Grabbing…" : label}
    </button>
  );
}

function Markets({
  markets, categories, history, now, selectedId, onSelect,
}: {
  markets: MarketView[];
  categories: Record<string, CategoryInfo>;
  history: Record<string, Point[]>;
  now: number;
  selectedId?: number;
  onSelect: (id: number) => void;
}) {
  return (
    <section className="grid content-start gap-3 sm:grid-cols-2">
      {markets.length === 0 && <p className="px-1 py-6 text-sm text-muted">Loading markets…</p>}
      {markets.map((m) => {
        const c = categories[m.def.category];
        const rate1h = (currentRateDay(m) / 24) * 100;
        const total = m.longOi + m.shortOi;
        const longShare = total ? (m.longOi / total) * 100 : 50;
        const stale = now - m.updatedAt > m.maxStaleness;
        const selected = selectedId === m.id;
        return (
          <button
            key={m.id}
            onClick={() => onSelect(m.id)}
            aria-pressed={selected}
            className={`flex flex-col rounded-xl border bg-surface p-4 text-left transition-colors hover:border-accent ${selected ? "border-accent bg-surface-2" : "border-line"}`}
          >
            <span className="flex items-center gap-2">
              <span className="flex -space-x-1.5">
                {c?.top3.map((src) => (
                  <Image key={src} src={src} alt="" width={20} height={20} unoptimized className="rounded-full ring-2 ring-surface" />
                ))}
              </span>
              <span className="text-sm font-semibold">{m.def.symbol}</span>
              <span className="truncate text-xs text-muted">{m.def.name}</span>
            </span>

            <span className="mt-3 text-base font-semibold leading-snug">{m.def.question}</span>

            <span className="mt-3 flex items-end justify-between gap-2">
              <span>
                <span className="num block text-xl font-semibold">{m.index.toFixed(3)}</span>
                <span className={`text-xs ${stale ? "text-warn" : "text-muted"}`}>
                  {big(c?.marketCap ?? m.index * m.def.divisor)} · {stale ? "stale" : `${age(Math.max(0, now - m.updatedAt))} ago`}
                </span>
              </span>
              {c?.change24h != null && (
                <span className={`num rounded-md px-2 py-1 text-sm font-semibold ${c.change24h >= 0 ? "bg-long/15 text-long" : "bg-short/15 text-short"}`}>
                  {pct(c.change24h)}
                  <span className="ml-1 text-[10px] font-normal opacity-80">24h</span>
                </span>
              )}
            </span>

            <span className="mt-3 block">
              <Sparkline points={history[m.def.symbol]} live={m.index} now={now} />
            </span>

            <span className="mt-3 block">
              <span className="flex h-1.5 overflow-hidden rounded-full bg-short/60">
                <span className="bg-long" style={{ width: `${longShare}%` }} />
              </span>
              <span className="num mt-1 flex justify-between text-[11px] text-muted">
                <span className="text-long">{total ? `${longShare.toFixed(0)}% long` : "no bets yet"}</span>
                <span className={rate1h > 0.00005 ? "text-short" : rate1h < -0.00005 ? "text-long" : ""}>
                  {rate1h > 0.00005 ? `longs pay ${rate1h.toFixed(4)}%/h` : rate1h < -0.00005 ? `shorts pay ${(-rate1h).toFixed(4)}%/h` : "balanced"}
                </span>
                {total > 0 && <span className="text-short">{(100 - longShare).toFixed(0)}% short</span>}
              </span>
            </span>
          </button>
        );
      })}
    </section>
  );
}

function TradePanel({ m, x }: { m: MarketView; x: X }) {
  const [side, setSide] = useState<1 | -1>(1);
  const [amount, setAmount] = useState("100");
  const [leverage, setLeverage] = useState(3);
  const collateral = Number(amount) || 0;
  const existing = x.positions.find((p) => p.market.id === m.id);
  const pv = previewOpen(m, side, collateral, leverage, existing);
  const rate1h = (currentRateDay(m) / 24) * 100 * side;
  const stale = x.now - m.updatedAt > m.maxStaleness;

  let blocker: string | undefined;
  if (!x.owner) blocker = "Connect a wallet to trade";
  else if (x.usdc === 0) blocker = "Grab your free chips first (top right)";
  else if (x.usdc != null && collateral > x.usdc) blocker = "Not enough chips";
  else if (stale) blocker = "Index is stale; waiting for the oracle";
  else if (!pv.ok) blocker = pv.reason;
  const lowSol = x.sol != null && x.sol < 0.005; // same threshold as /api/gas

  return (
    <section id="trade" className="scroll-mt-4 self-start rounded-xl border border-line bg-surface p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">{m.def.name}</h2>
        <span className="text-xs text-muted">{m.def.symbol}-PERP</span>
      </div>
      <p className="mt-1 text-base font-semibold">{m.def.question}</p>
      <p className="mt-1 text-xs text-muted">{m.def.blurb}</p>
      <p className="mt-2 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
        Price <span className="num font-semibold text-fg">{m.index.toFixed(3)}</span> = {big(m.index * m.def.divisor)} total market
        cap on CoinGecko. It moves when the whole category moves.
      </p>
      <PriceChart
        points={x.history[m.def.symbol]}
        live={m.index}
        now={x.now}
        entry={existing?.entry}
        liq={existing ? positionStats(existing, x.now).liqPrice : undefined}
      />
      <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-surface-2 p-1 text-sm font-semibold">
        <button onClick={() => setSide(1)} className={`rounded-md py-2 ${side > 0 ? "bg-long text-black" : "text-muted"}`}>
          Long
          <span className="block text-[11px] font-normal">yes, it grows</span>
        </button>
        <button onClick={() => setSide(-1)} className={`rounded-md py-2 ${side < 0 ? "bg-short text-black" : "text-muted"}`}>
          Short
          <span className="block text-[11px] font-normal">no, it shrinks</span>
        </button>
      </div>

      <label className="mt-4 block text-xs text-muted" htmlFor="amount">Chips to put in (your margin, the most you can lose)</label>
      <div className="mt-1 flex items-center rounded-lg border border-line bg-bg focus-within:border-accent">
        <input
          id="amount"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          className="num min-w-0 flex-1 bg-transparent px-3 py-2.5 outline-none"
        />
        {x.usdc != null && (
          <button onClick={() => setAmount(String(Math.floor(x.usdc! * 100) / 100))} className="px-3 text-xs text-muted hover:text-fg">
            Max {x.usdc.toLocaleString(undefined, { maximumFractionDigits: 0 })}
          </button>
        )}
      </div>

      <div className="mt-4 flex justify-between text-xs text-muted">
        <label htmlFor="lev">Leverage (multiplies wins and losses)</label>
        <span className="num font-semibold text-fg">{leverage}x</span>
      </div>
      <input
        id="lev"
        type="range"
        min={1}
        max={m.maxLeverage}
        step={0.5}
        value={leverage}
        onChange={(e) => setLeverage(Number(e.target.value))}
        className="mt-2 w-full accent-[var(--accent)]"
      />

      {pv.ok && collateral > 0 && <Outcome m={m} side={side} notional={pv.notional} collateral={collateral} liq={pv.liqPrice} />}

      <dl className="mt-4 space-y-1.5 text-sm">
        <Row k="Position size" v={usd(pv.notional)} />
        <Row k="Est. entry price" v={pv.fill.toFixed(4)} />
        <Row k="Fee" v={usd(pv.fee)} />
        <Row k="Liquidation price" v={pv.liqPrice ? pv.liqPrice.toFixed(4) : "–"} />
        <Row
          k="Funding /1h"
          v={
            Math.abs(rate1h) < 0.00005 ? (
              <span className="text-muted">none (balanced)</span>
            ) : (
              <span className={rate1h > 0 ? "text-short" : "text-long"}>
                {rate1h > 0 ? "you pay " : "you earn "}
                {Math.abs(rate1h).toFixed(4)}%
              </span>
            )
          }
        />
      </dl>

      <button
        disabled={!!blocker || x.busy !== null}
        onClick={() => x.open(m, side, collateral, leverage)}
        className={`mt-4 w-full rounded-lg py-3 text-sm font-semibold text-black disabled:opacity-40 ${side > 0 ? "bg-long" : "bg-short"}`}
      >
        {x.busy === "open" ? "Confirm in wallet…" : `${side > 0 ? "Long" : "Short"} ${m.def.symbol} with ${collateral.toLocaleString()} chips`}
      </button>
      {blocker && x.owner && <p className="mt-2 text-xs text-muted">{blocker}</p>}
      {lowSol && (
        <p className="mt-2 text-xs text-warn">
          You need a little {CLUSTER} SOL for transaction fees.{" "}
          <button onClick={x.airdropSol} disabled={x.busy !== null} className="underline">
            {x.busy === "airdrop" ? "Sending…" : CLUSTER === "devnet" ? "Get free SOL" : "Airdrop 1 SOL"}
          </button>
          {CLUSTER === "devnet" && (
            <>
              {" "}or{" "}
              <a className="underline" href="https://faucet.solana.com" target="_blank" rel="noopener">use the Solana faucet</a>
            </>
          )}
        </p>
      )}
    </section>
  );
}

function Outcome({ m, side, notional, collateral, liq }: { m: MarketView; side: 1 | -1; notional: number; collateral: number; liq: number | null | undefined }) {
  // A 10% move in the index changes the position's value by about 10% of its size.
  const swing = notional * 0.1;
  const up = side * swing;
  const liqMove = liq ? ((liq - m.index) / m.index) * 100 : null;
  const line = (label: string, v: number) => (
    <div className="flex justify-between">
      <span>{label}</span>
      <span className={`num font-semibold ${v >= 0 ? "text-long" : "text-short"}`}>
        {v >= 0 ? "win" : "lose"} ~{usd(Math.abs(v), 0)} ({pct((v / collateral) * 100, 0)})
      </span>
    </div>
  );
  return (
    <div className="mt-4 space-y-1 rounded-lg border border-line px-3 py-2 text-xs text-muted">
      {line(`If ${m.def.symbol} goes up 10%`, up)}
      {line(`If ${m.def.symbol} goes down 10%`, -up)}
      {liqMove != null && (
        <div className="pt-1">
          If it {liqMove < 0 ? "falls" : "rises"} about {Math.abs(liqMove).toFixed(0)}%, the position is closed and you lose the {collateral.toLocaleString()} chips.
        </div>
      )}
    </div>
  );
}

function HowToPlay({ x }: { x: X }) {
  const steps = [
    { t: "Connect a wallet", d: `Phantom, Solflare or Backpack, switched to ${CLUSTER}.`, done: !!x.owner },
    { t: "Grab free chips", d: "Top right: first free SOL for fees (if you have none), then 10,000 play chips, once a day.", done: (x.usdc ?? 0) > 0 || x.positions.length > 0 },
    { t: "Pick a narrative and call it", d: "Long if you think the category grows, Short if you think it shrinks.", done: x.positions.length > 0 },
    { t: "Close when you like", d: "Your chips come back plus your win, or minus your loss.", done: false },
  ];
  const current = steps.findIndex((s) => !s.done);
  return (
    <section className="mb-4 rounded-xl border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">How to play</h2>
        <span className="text-xs text-muted">
          Bet on whole crypto trends, not single coins. Prices come from CoinGecko. Chips are free and have no value.
        </span>
      </div>
      <ol className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((s, i) => (
          <li
            key={s.t}
            className={`rounded-lg border px-3 py-2 ${i === current ? "border-accent" : "border-line"} ${s.done ? "opacity-60" : ""}`}
          >
            <span className="num mr-1.5 text-xs text-muted">{s.done ? "✓" : i + 1}</span>
            <span className="font-medium">{s.t}</span>
            <span className="mt-0.5 block text-xs text-muted">{s.d}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{k}</dt>
      <dd className="num">{v}</dd>
    </div>
  );
}

function Positions({ x }: { x: X }) {
  if (!x.owner) return null;
  return (
    <section className="mt-6">
      <h2 className="mb-2 font-semibold">Your positions</h2>
      {x.positions.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface px-4 py-6 text-sm text-muted">No open positions.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-xs text-muted">
              <tr className="border-b border-line">
                {["Market", "Size", "Entry", "Index", "PnL", "Funding", "Margin", "Liq. price", ""].map((h) => (
                  <th key={h} className="px-3 py-2 text-right font-normal first:text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {x.positions.map((p) => (
                <PositionRow key={p.key.toBase58()} p={p} x={x} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PositionRow({ p, x }: { p: PositionView; x: X }) {
  const s = positionStats(p, x.now);
  const long = p.size > 0;
  const pnlPct = (s.pnl / p.collateral) * 100;
  return (
    <tr className="num border-b border-line last:border-0">
      <td className="px-3 py-3">
        <span className="font-semibold">{p.market.def.symbol}</span>{" "}
        <span className={long ? "text-long" : "text-short"}>{long ? "Long" : "Short"} {s.leverage.toFixed(1)}x</span>
      </td>
      <td className="px-3 text-right">{usd(s.notional)}</td>
      <td className="px-3 text-right">{p.entry.toFixed(4)}</td>
      <td className="px-3 text-right">{p.market.index.toFixed(4)}</td>
      <td className={`px-3 text-right ${s.pnl >= 0 ? "text-long" : "text-short"}`}>
        {signed(s.pnl)} <span className="text-xs">({pct(pnlPct, 1)})</span>
      </td>
      <td className={`px-3 text-right ${s.funding > 0 ? "text-short" : "text-long"}`}>{signed(-s.funding)}</td>
      <td className="px-3 text-right">
        {usd(p.collateral)}
        <button
          onClick={() => x.deposit(p, 100)}
          disabled={x.busy !== null}
          className="ml-2 rounded border border-line px-1.5 text-xs text-muted hover:text-fg"
          title="Add 100 chips of margin"
        >
          +100
        </button>
      </td>
      <td className="px-3 text-right">{s.liqPrice ? s.liqPrice.toFixed(4) : "–"}</td>
      <td className="px-3 text-right">
        <button
          onClick={() => x.close(p)}
          disabled={x.busy !== null}
          className="rounded-md border border-line px-3 py-1.5 text-xs font-medium hover:border-accent disabled:opacity-50"
        >
          {x.busy === `close-${p.market.id}` ? "Closing…" : "Close"}
        </button>
      </td>
    </tr>
  );
}

function Explainer() {
  return (
    <section className="mt-10 grid gap-4 text-sm text-muted md:grid-cols-3">
      <div>
        <h3 className="mb-1 font-semibold text-fg">What you&apos;re trading</h3>
        Each market tracks a whole crypto narrative, not one coin. MEME&apos;s index is the total market cap of all meme coins on
        CoinGecko in billions of dollars. If memes pump, MEME goes up.
      </div>
      <div>
        <h3 className="mb-1 font-semibold text-fg">How the price is set</h3>
        Every few minutes a keeper reads CoinGecko&apos;s category market caps and writes them on-chain. If most players bet the
        same way, that side pays a small hourly fee (funding) to the other side, so a crowded bet costs more to hold. There is
        no expiry: you keep your call as long as you like.
      </div>
      <div>
        <h3 className="mb-1 font-semibold text-fg">Chips, not money</h3>
        You play with chips: a test token with no value (1 chip counts as $1). Every wallet can grab 10,000 chips once a day.
        Everything runs on Solana {CLUSTER}.
      </div>
    </section>
  );
}
