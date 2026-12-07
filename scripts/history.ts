// Price history for the charts. The program only keeps the latest index, and devnet
// RPCs only serve a few hours of transactions, so the keeper keeps its own record:
// one row every 5 minutes, stored as history.json on the repo's `history` branch.
// Each save replaces the branch with a single new commit, so the repo doesn't grow.
//   GH_TOKEN, GITHUB_REPOSITORY  (set in GitHub Actions; without them nothing is saved)

import { markets } from "./lib.ts";

export interface History {
  /** Market symbols, in the column order of each row. */
  symbols: string[];
  /** [unix seconds, index price per symbol (null if missing)] */
  rows: (number | null)[][];
}

export const STEP = Number(process.env.HISTORY_STEP ?? 300); // seconds between rows
const KEEP = 7 * 24 * 3600; // keep a week
const BRANCH = "history";
const FILE = "history.json";

const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GH_TOKEN;
export const canSave = !!(repo && token);

async function gh(method: string, url: string, body?: unknown) {
  const res = await fetch(`https://api.github.com/repos/${repo}${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && res.status !== 404) throw new Error(`GitHub ${method} ${url}: HTTP ${res.status} ${await res.text()}`);
  return res.status === 404 ? null : res.json();
}

export function empty(): History {
  return { symbols: markets.map((m) => m.symbol), rows: [] };
}

/** Load the saved history (or an empty one). Columns are mapped to the current market list. */
export async function load(): Promise<History> {
  if (!canSave) return empty();
  const file = await gh("GET", `/contents/${FILE}?ref=${BRANCH}`);
  if (!file) return empty();
  const saved = JSON.parse(Buffer.from(file.content, "base64").toString("utf8")) as History;
  return normalize(saved);
}

export function normalize(h: History): History {
  const out = empty();
  const col = out.symbols.map((s) => h.symbols.indexOf(s));
  out.rows = h.rows.map((r) => [r[0], ...col.map((c) => (c >= 0 ? r[c + 1] ?? null : null))]);
  return out;
}

/** Add a row if at least STEP seconds passed since the last one. Returns true if added. */
export function record(h: History, t: number, prices: Map<string, number>): boolean {
  const last = h.rows.at(-1);
  if (last && t - (last[0] as number) < STEP - 30) return false;
  h.rows.push([t, ...h.symbols.map((s) => (prices.has(s) ? Math.round(prices.get(s)! * 1e4) / 1e4 : null))]);
  h.rows = h.rows.filter((r) => (r[0] as number) >= t - KEEP);
  return true;
}

/** Replace the history branch with one commit holding history.json. */
export async function save(h: History): Promise<void> {
  if (!canSave) return;
  const blob = await gh("POST", "/git/blobs", { content: JSON.stringify(h), encoding: "utf-8" });
  // Stop Vercel from trying to deploy this data-only branch (the project's root is app/).
  const noDeploy = await gh("POST", "/git/blobs", { content: '{ "git": { "deploymentEnabled": false } }\n', encoding: "utf-8" });
  const tree = await gh("POST", "/git/trees", {
    tree: [
      { path: FILE, mode: "100644", type: "blob", sha: blob.sha },
      { path: "vercel.json", mode: "100644", type: "blob", sha: noDeploy.sha },
      { path: "app/vercel.json", mode: "100644", type: "blob", sha: noDeploy.sha },
    ],
  });
  const commit = await gh("POST", "/git/commits", { message: "price history", tree: tree.sha, parents: [] });
  // Updating a missing ref fails with 422, so check first.
  if (await gh("GET", `/git/ref/heads/${BRANCH}`)) {
    await gh("PATCH", `/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: true });
  } else {
    await gh("POST", "/git/refs", { ref: `refs/heads/${BRANCH}`, sha: commit.sha });
  }
}
