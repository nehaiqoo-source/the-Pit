// Admin: change how old an index price can be before trading pauses, on every market.
// Other market parameters are kept as they are.
//   RPC_URL=https://api.devnet.solana.com MAX_STALENESS=7200 npm run set-staleness

import { BN, markets, program, pdas, loadKeypair, RPC_URL } from "./lib.ts";

const seconds = Number(process.env.MAX_STALENESS);
if (!Number.isInteger(seconds) || seconds < 60 || seconds > 86_400) {
  throw new Error("Set MAX_STALENESS to whole seconds between 60 and 86400");
}

const admin = loadKeypair(process.env.ADMIN_KEYPAIR ?? "~/.config/solana/id.json");
const p = program(admin);
const k = pdas(p.programId);
console.log(`setting max staleness to ${seconds}s on ${RPC_URL}`);

for (const m of markets) {
  const market = k.market(m.id);
  const current = await p.account.market.fetch(market);
  const before = Number(current.params.maxStaleness.toString());
  if (before === seconds) {
    console.log(`${m.symbol}: already ${seconds}s`);
    continue;
  }
  const sig = await p.methods
    .setMarketParams({ ...current.params, maxStaleness: new BN(seconds) })
    .accountsPartial({ admin: admin.publicKey, market })
    .rpc();
  const after = Number((await p.account.market.fetch(market)).params.maxStaleness.toString());
  console.log(`${m.symbol}: ${before}s -> ${after}s`, sig.slice(0, 16));
}
