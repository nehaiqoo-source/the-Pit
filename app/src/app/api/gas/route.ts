// Devnet gas drip. The public devnet airdrop is closed, so a new wallet has no SOL to pay
// fees and can't even claim chips. This sends a small amount of devnet SOL from a sponsor
// wallet to wallets that have (almost) none.
//
// Abuse limits: only wallets below MIN_BALANCE, one drip per wallet and per IP per day
// (in memory, per server instance), a global hourly cap, and the sponsor keeps a reserve.
// It's devnet SOL with no value; the worst case is the sponsor runs dry and needs a top-up.
//
// Env: GAS_SPONSOR_KEYPAIR_JSON (secret key as a JSON array), NEXT_PUBLIC_RPC_URL
import { NextResponse } from "next/server";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";

export const dynamic = "force-dynamic";

const DRIP = 0.02 * LAMPORTS_PER_SOL; // enough for the faucet claim and many trades
const MIN_BALANCE = 0.005 * LAMPORTS_PER_SOL;
const RESERVE = 0.1 * LAMPORTS_PER_SOL;
const DAY = 24 * 60 * 60 * 1000;
const HOURLY_CAP = 60;

const byWallet = new Map<string, number>();
const byIp = new Map<string, number>();
let hour = { start: 0, count: 0 };

function sponsor(): Keypair | null {
  const raw = process.env.GAS_SPONSOR_KEYPAIR_JSON;
  if (!raw) return null;
  try {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  } catch {
    return null;
  }
}

const recent = (m: Map<string, number>, k: string, now: number) => (m.get(k) ?? 0) > now - DAY;

export async function POST(req: Request) {
  if (process.env.NEXT_PUBLIC_CLUSTER !== "devnet") return NextResponse.json({ error: "Gas drip is devnet only" }, { status: 400 });
  const payer = sponsor();
  if (!payer) return NextResponse.json({ error: "Gas drip is not set up" }, { status: 503 });

  let wallet: PublicKey;
  try {
    const body = (await req.json()) as { wallet?: unknown };
    if (typeof body.wallet !== "string") throw new Error();
    wallet = new PublicKey(body.wallet);
  } catch {
    return NextResponse.json({ error: "Bad wallet address" }, { status: 400 });
  }

  const now = Date.now();
  const ip = (req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim();
  const key = wallet.toBase58();
  if (recent(byWallet, key, now) || recent(byIp, ip, now)) {
    return NextResponse.json({ error: "Already sent you gas today. Try again tomorrow." }, { status: 429 });
  }
  if (now - hour.start > DAY / 24) hour = { start: now, count: 0 };
  if (hour.count >= HOURLY_CAP) return NextResponse.json({ error: "Gas drip is busy. Try again in a bit." }, { status: 429 });

  const conn = new Connection(process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
  const [have, pool] = await Promise.all([conn.getBalance(wallet), conn.getBalance(payer.publicKey)]);
  if (have >= MIN_BALANCE) return NextResponse.json({ error: "You already have enough SOL for fees" }, { status: 400 });
  if (pool < DRIP + RESERVE) return NextResponse.json({ error: "Gas drip is empty right now" }, { status: 503 });

  // Reserve the slot before sending so parallel requests can't double-dip.
  byWallet.set(key, now);
  byIp.set(ip, now);
  hour.count++;
  try {
    const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: wallet, lamports: DRIP }));
    const sig = await sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed" });
    return NextResponse.json({ sig, sol: DRIP / LAMPORTS_PER_SOL });
  } catch {
    byWallet.delete(key);
    byIp.delete(ip);
    hour.count--;
    return NextResponse.json({ error: "Couldn't send gas, try again" }, { status: 502 });
  }
}
