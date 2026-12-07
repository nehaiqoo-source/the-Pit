// Admin: give the chips mint a name, symbol and logo (Metaplex metadata) so wallets
// show "Pit Chips" instead of an unknown token. Safe to re-run: it updates in place.
//   RPC_URL=https://api.devnet.solana.com npm run set-metadata
//   METADATA_URI  override the JSON location

import { web3, program, pdas, loadKeypair, RPC_URL } from "./lib.ts";

const NAME = "Pit Chips";
const SYMBOL = "CHIPS";
const URI =
  process.env.METADATA_URI ?? "https://raw.githubusercontent.com/nehaiqoo-source/long-tail-perps/main/app/public/chips.json";
const MPL = new web3.PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

const admin = loadKeypair(process.env.ADMIN_KEYPAIR ?? "~/.config/solana/id.json");
const p = program(admin);
const k = pdas(p.programId);
const [metadata] = web3.PublicKey.findProgramAddressSync([Buffer.from("metadata"), MPL.toBuffer(), k.mint.toBuffer()], MPL);

console.log(`cluster ${RPC_URL}\nmint    ${k.mint}\nmetadata ${metadata}\nuri     ${URI}`);
const sig = await p.methods
  .setTokenMetadata(NAME, SYMBOL, URI)
  .accountsPartial({ admin: admin.publicKey, mint: k.mint, metadata, tokenMetadataProgram: MPL })
  .rpc();
console.log("metadata set", sig);
