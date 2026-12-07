"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
  CLUSTER, PDA, ata, getProgram, fetchMarkets, fetchPositions, toBN, errorMessage, previewOpen, fillPrice, SLIPPAGE,
  type MarketView, type PositionView,
} from "./perps";

export interface CategoryInfo {
  marketCap: number | null;
  change24h: number | null;
  volume24h: number | null;
  top3: string[];
  updatedAt: string | null;
}

export interface Notice {
  kind: "ok" | "error";
  text: string;
  sig?: string;
}

export function useExchange() {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const program = useMemo(() => getProgram(connection, wallet), [connection, wallet]);
  const owner = wallet?.publicKey ?? null;

  const [markets, setMarkets] = useState<MarketView[]>([]);
  const [positions, setPositions] = useState<PositionView[]>([]);
  const [categories, setCategories] = useState<Record<string, CategoryInfo>>({});
  const [history, setHistory] = useState<Record<string, [number, number][]>>({});
  const [usdc, setUsdc] = useState<number | null>(null);
  const [sol, setSol] = useState<number | null>(null);
  const [faucet, setFaucet] = useState<{ amount: number; nextAt: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const refresh = useCallback(async () => {
    try {
      const ms = await fetchMarkets(program);
      setMarkets(ms);
      setLoadError(null);
      if (!owner) {
        setPositions([]);
        setUsdc(null);
        setSol(null);
        setFaucet(null);
        return;
      }
      const [ps, bal, lamports, cfg, claim] = await Promise.all([
        fetchPositions(program, owner, ms),
        connection.getTokenAccountBalance(ata(owner)).then((b) => Number(b.value.amount) / 1e6).catch(() => 0),
        connection.getBalance(owner),
        program.account.config.fetch(PDA.config),
        program.account.faucetClaim.fetchNullable(PDA.faucet(owner)),
      ]);
      setPositions(ps);
      setUsdc(bal);
      setSol(lamports / LAMPORTS_PER_SOL);
      setFaucet({
        amount: Number(cfg.faucetAmount.toString()) / 1e6,
        nextAt: claim ? Number(claim.lastClaim.toString()) + Number(cfg.faucetCooldown.toString()) : 0,
      });
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, [program, owner, connection]);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const t = setInterval(refresh, 10_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [refresh]);

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/categories")
        .then((r) => (r.ok ? r.json() : {}))
        .then((d) => live && setCategories(d))
        .catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  // Chart history: one point every few minutes, saved by the keeper.
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/history")
        .then((r) => (r.ok ? r.json() : {}))
        .then((d) => live && setHistory(d))
        .catch(() => {});
    load();
    const t = setInterval(load, 300_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  const run = useCallback(
    async (label: string, fn: () => Promise<string>, ok: string) => {
      setBusy(label);
      setNotice(null);
      try {
        const sig = await fn();
        setNotice({ kind: "ok", text: ok, sig });
        await refresh();
      } catch (e) {
        setNotice({ kind: "error", text: errorMessage(e) });
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  const airdropSol = useCallback(() => {
    if (!owner) return;
    return run(
      "airdrop",
      async () => {
        if (CLUSTER === "devnet") {
          // The public devnet airdrop is closed; our server sends a little gas instead.
          const res = await fetch("/api/gas", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ wallet: owner.toBase58() }),
          });
          const out = (await res.json()) as { sig?: string; error?: string };
          if (!res.ok || !out.sig) throw new Error(out.error ?? "Couldn't get gas");
          return out.sig;
        }
        const sig = await connection.requestAirdrop(owner, LAMPORTS_PER_SOL);
        await connection.confirmTransaction(sig, "confirmed");
        return sig;
      },
      CLUSTER === "devnet" ? "Got free devnet SOL for fees. Now grab your chips." : "Received 1 test SOL for fees",
    );
  }, [owner, connection, run]);

  const claimFaucet = useCallback(() => {
    if (!owner) return;
    return run(
      "faucet",
      () => program.methods.claimFaucet().accountsPartial({ user: owner, userToken: ata(owner) }).rpc(),
      `You got ${faucet?.amount.toLocaleString() ?? ""} chips`,
    );
  }, [owner, program, run, faucet]);

  const open = useCallback(
    (m: MarketView, side: 1 | -1, collateral: number, leverage: number) => {
      if (!owner) return;
      const existing = positions.find((p) => p.market.id === m.id);
      const pv = previewOpen(m, side, collateral, leverage, existing);
      const limit = pv.fill * (side > 0 ? 1 + SLIPPAGE : 1 - SLIPPAGE);
      return run(
        "open",
        () =>
          program.methods
            .openPosition(toBN(pv.delta), toBN(collateral), toBN(limit))
            .accountsPartial({ owner, market: m.key, position: PDA.position(m.key, owner), ownerToken: ata(owner) })
            .rpc(),
        `${side > 0 ? "Long" : "Short"} ${m.def.symbol} opened`,
      );
    },
    [owner, positions, program, run],
  );

  const close = useCallback(
    (p: PositionView) => {
      if (!owner) return;
      const fill = fillPrice(p.market, -p.size);
      const limit = fill * (p.size > 0 ? 1 - SLIPPAGE : 1 + SLIPPAGE);
      return run(
        `close-${p.market.id}`,
        () =>
          program.methods
            .closePosition(toBN(limit))
            .accountsPartial({ owner, market: p.market.key, position: p.key, ownerToken: ata(owner) })
            .rpc(),
        `${p.market.def.symbol} position closed`,
      );
    },
    [owner, program, run],
  );

  const deposit = useCallback(
    (p: PositionView, amount: number) => {
      if (!owner) return;
      return run(
        `deposit-${p.market.id}`,
        () =>
          program.methods
            .depositCollateral(toBN(amount))
            .accountsPartial({ owner, market: p.market.key, position: p.key, ownerToken: ata(owner) })
            .rpc(),
        `Added ${amount} chips of margin to ${p.market.def.symbol}`,
      );
    },
    [owner, program, run],
  );

  return {
    owner, markets, positions, categories, history, usdc, sol, faucet, now, loadError, busy, notice,
    setNotice, airdropSol, claimFaucet, open, close, deposit,
  };
}
