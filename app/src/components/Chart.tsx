"use client";

import { useMemo, useRef, useState } from "react";

export type Point = [number, number]; // [unix seconds, index]

const RANGES = [
  { label: "6h", s: 6 * 3600 },
  { label: "24h", s: 24 * 3600 },
  { label: "7d", s: 7 * 24 * 3600 },
] as const;

/** History plus the live index as the last point. */
function withLive(points: Point[] | undefined, live: number, now: number): Point[] {
  const p = (points ?? []).filter(([t]) => t < now - 60);
  return [...p, [now, live]];
}

function scale(points: Point[], w: number, h: number, pad: number, extra: number[] = []) {
  const t0 = points[0][0];
  const t1 = points.at(-1)![0];
  const vs = [...points.map((p) => p[1]), ...extra];
  let lo = Math.min(...vs);
  let hi = Math.max(...vs);
  if (hi - lo < hi * 1e-4) {
    hi += hi * 5e-4;
    lo -= lo * 5e-4;
  }
  const x = (t: number) => (t1 === t0 ? w : ((t - t0) / (t1 - t0)) * w);
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (h - 2 * pad);
  return { x, y, lo, hi };
}

const path = (points: Point[], x: (t: number) => number, y: (v: number) => number) =>
  points.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("");

/** Small trend line for a market card. Color follows the change over the period shown. */
export function Sparkline({ points, live, now }: { points?: Point[]; live: number; now: number }) {
  const data = withLive(points, live, now).filter(([t]) => t >= now - 24 * 3600);
  if (data.length < 3) return <span className="block h-8" aria-hidden />;
  const w = 120;
  const h = 32;
  const { x, y } = scale(data, w, h, 3);
  const up = data.at(-1)![1] >= data[0][1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="block h-8 w-full" aria-hidden>
      <path d={path(data, x, y)} fill="none" stroke={up ? "var(--long)" : "var(--short)"} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const timeLabel = (t: number, span: number) =>
  new Date(t * 1000).toLocaleString(undefined, span > 2 * 86400 ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });

interface Candle {
  t: number; // bucket start
  o: number;
  h: number;
  l: number;
  c: number;
}

/** Group points into candles. Each candle opens at the previous candle's close, so there are no gaps. */
function candles(points: Point[], size: number): Candle[] {
  const out: Candle[] = [];
  for (const [t, v] of points) {
    const b = Math.floor(t / size) * size;
    const cur = out.at(-1);
    if (cur && cur.t === b) {
      cur.h = Math.max(cur.h, v);
      cur.l = Math.min(cur.l, v);
      cur.c = v;
    } else {
      const o = cur ? cur.c : v;
      out.push({ t: b, o, h: Math.max(o, v), l: Math.min(o, v), c: v });
    }
  }
  return out;
}

/** Candle size per range: about 12 to 42 candles. */
const CANDLE = { [6 * 3600]: 1800, [24 * 3600]: 3600, [7 * 24 * 3600]: 4 * 3600 } as Record<number, number>;

/** Price chart for the trade panel: line or candles, with optional entry and liquidation lines. */
export function PriceChart({
  points, live, now, entry, liq,
}: {
  points?: Point[];
  live: number;
  now: number;
  entry?: number;
  liq?: number | null;
}) {
  const [range, setRange] = useState<number>(RANGES[1].s);
  const [mode, setMode] = useState<"line" | "candles">("line");
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const all = useMemo(() => withLive(points, live, now), [points, live, now]);
  const data = all.filter(([t]) => t >= now - range);
  const cs = useMemo(() => candles(data, CANDLE[range]), [data, range]);
  const w = 300;
  const h = 120;

  const tab = (active: boolean) => `rounded px-1.5 py-0.5 ${active ? "bg-surface-2 text-fg" : "hover:text-fg"}`;
  const head = (
    <div className="flex items-center justify-between text-xs text-muted">
      <span className="flex gap-1">
        <button onClick={() => { setMode("line"); setHover(null); }} className={tab(mode === "line")}>Line</button>
        <button onClick={() => { setMode("candles"); setHover(null); }} className={tab(mode === "candles")}>Candles</button>
      </span>
      <span className="flex gap-1">
        {RANGES.map((r) => (
          <button key={r.label} onClick={() => { setRange(r.s); setHover(null); }} className={tab(range === r.s)}>
            {r.label}
          </button>
        ))}
      </span>
    </div>
  );

  if (data.length < 3) {
    return (
      <div className="mt-3">
        {head}
        <p className="mt-1 flex h-[120px] items-center justify-center rounded-lg bg-surface-2 text-xs text-muted">
          Collecting price history. A point is added every few minutes.
        </p>
      </div>
    );
  }

  // Show the entry and liquidation lines only when they fit near the chart, so they don't flatten the price.
  const first = data[0][1];
  const last = data.at(-1)![1];
  const lines = [entry, liq].filter((v): v is number => !!v && Math.abs(v - last) / last < 0.25);
  const lows = mode === "candles" ? cs.flatMap((c) => [c.h, c.l]) : [];
  const { x, y } = scale(data, w, h, 8, [...lines, ...lows]);
  const change = ((last - first) / first) * 100;
  const up = change >= 0;
  const color = up ? "var(--long)" : "var(--short)";
  // Label the change by the time actually covered (history may be shorter than the range).
  const span = data.at(-1)![0] - data[0][0];
  const spanLabel =
    span >= range - 1800 ? RANGES.find((r) => r.s === range)?.label : span >= 3600 ? `${Math.round(span / 3600)}h` : `${Math.max(1, Math.round(span / 60))}m`;

  // Candles sit in equal slots across the width.
  const slot = w / Math.max(cs.length, 1);
  const cx = (i: number) => slot * (i + 0.5);

  const onMove = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    if (mode === "candles") return setHover(Math.min(cs.length - 1, Math.max(0, Math.floor(f * cs.length))));
    const t = data[0][0] + f * (data.at(-1)![0] - data[0][0]);
    let best = 0;
    for (let i = 1; i < data.length; i++) if (Math.abs(data[i][0] - t) < Math.abs(data[best][0] - t)) best = i;
    setHover(best);
  };

  const hp = mode === "line" && hover != null ? data[hover] : null;
  const hc = mode === "candles" && hover != null ? cs[hover] : null;
  const f4 = (v: number) => v.toFixed(4);
  const line = path(data, x, y);

  return (
    <div className="mt-3">
      {head}
      <div className="num mt-1 flex items-baseline justify-between gap-2 text-xs">
        {hc ? (
          <span className="text-muted">
            O <span className="text-fg">{f4(hc.o)}</span> H <span className="text-fg">{f4(hc.h)}</span> L{" "}
            <span className="text-fg">{f4(hc.l)}</span> C <span className={hc.c >= hc.o ? "text-long" : "text-short"}>{f4(hc.c)}</span>
          </span>
        ) : (
          <span className="font-semibold text-fg">{f4((hp ?? data.at(-1)!)[1])}</span>
        )}
        <span className={hp || hc ? "text-muted" : up ? "text-long" : "text-short"}>
          {hp ? timeLabel(hp[0], range) : hc ? timeLabel(hc.t, range) : `${up ? "+" : ""}${change.toFixed(2)}% in ${spanLabel}`}
        </span>
      </div>
      <svg
        ref={ref}
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        className="mt-1 block h-[120px] w-full touch-none rounded-lg bg-surface-2"
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`Index price over the last ${spanLabel}: ${f4(first)} to ${f4(last)}`}
      >
        {mode === "line" ? (
          <>
            <path d={`${line}L${w},${h}L0,${h}Z`} fill={color} opacity={0.12} />
            <path d={line} fill="none" stroke={color} strokeWidth={1.75} vectorEffect="non-scaling-stroke" />
          </>
        ) : (
          cs.map((c, i) => {
            const col = c.c >= c.o ? "var(--long)" : "var(--short)";
            const top = y(Math.max(c.o, c.c));
            const bh = Math.max(1, y(Math.min(c.o, c.c)) - top);
            return (
              <g key={c.t} opacity={hc && hc !== c ? 0.6 : 1}>
                <line x1={cx(i)} x2={cx(i)} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                <rect x={cx(i) - slot * 0.3} width={slot * 0.6} y={top} height={bh} fill={col} />
              </g>
            );
          })
        )}
        {entry != null && lines.includes(entry) && (
          <line x1={0} x2={w} y1={y(entry)} y2={y(entry)} stroke="var(--muted)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        )}
        {liq != null && lines.includes(liq) && (
          <line x1={0} x2={w} y1={y(liq)} y2={y(liq)} stroke="var(--warn)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        )}
        {hp && <line x1={x(hp[0])} x2={x(hp[0])} y1={0} y2={h} stroke="var(--muted)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
      {(entry != null || liq != null) && (
        <div className="num mt-1 flex gap-3 text-[11px] text-muted">
          {entry != null && <span>- - your entry {f4(entry)}</span>}
          {liq != null && <span className="text-warn">- - liquidation {f4(liq)}</span>}
        </div>
      )}
    </div>
  );
}
