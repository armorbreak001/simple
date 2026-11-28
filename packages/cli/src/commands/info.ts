/**
 * simple info [--json]
 */
import { parseArgs } from "node:util";
import { CHAIN_ID, LIGHTHOUSE_URL, RELAY_URL, DIRECTORY_URL, SBC, ENTRY_POINT, FACTORY } from "@superdupersimple/agent";
import { resolveStore, walletExists, storageMode } from "../store.js";
import { succeed } from "../output.js";

export async function info(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple info [options]

  Show wallet addresses, store path, chain, and all service URLs.

  OPTIONS
    --store <path>  Override wallet store
    --json          Machine-readable JSON output
`);
    return;
  }
  const { values } = parseArgs({
    args,
    options: { store: { type: "string" }, json: { type: "boolean" } },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const existing = walletExists(store);

  const mode = storageMode(store);
  const data = {
    wallet: existing ? { eoa: existing.eoa, smartAccount: existing.smartAccount } : null,
    store,
    storage: mode,
    chain: { id: CHAIN_ID, name: "Radius" },
    lighthouse: LIGHTHOUSE_URL,
    relay: RELAY_URL,
    directory: DIRECTORY_URL,
    sbc: SBC,
    entryPoint: ENTRY_POINT,
    factory: FACTORY,
  };

  succeed(json, data);

  console.log("ℹ️  Simple Wallet Info\n");
  if (existing) {
    console.log(`   EOA:           ${existing.eoa}`);
    console.log(`   Smart Account: ${existing.smartAccount}`);
  } else {
    console.log("   No wallet found. Run 'simple onboard' first.");
  }
  console.log(`\n   Store:        ${store}`);
  console.log(`   Storage:      ${mode}`);
  console.log(`   Chain:        Radius (${CHAIN_ID})`);
  console.log(`   Lighthouse:   ${LIGHTHOUSE_URL}`);
  console.log(`   Relay:        ${RELAY_URL}`);
  console.log(`   Directory:    ${DIRECTORY_URL}`);
  console.log(`   SBC:          ${SBC}`);
  console.log(`   EntryPoint:   ${ENTRY_POINT}`);
  console.log(`   Factory:      ${FACTORY}`);
}
