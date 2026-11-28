/**
 * simple info
 *
 * Show wallet addresses and store location. Never shows private keys.
 */
import { CHAIN_ID, LIGHTHOUSE_URL, RELAY_URL, DIRECTORY_URL, SBC, ENTRY_POINT, FACTORY } from "@simple/agent";
import { resolveStore, walletExists } from "../store.js";

export async function info(args: string[]): Promise<void> {
  const store = resolveStore(args);
  const existing = walletExists(store);

  console.log("ℹ️  Simple Wallet Info\n");

  if (existing) {
    console.log(`   EOA:          ${existing.eoa}`);
    console.log(`   Smart Account: ${existing.smartAccount}`);
  } else {
    console.log("   No wallet found. Run 'simple onboard' first.");
  }

  console.log(`\n   Store:        ${store}`);
  console.log(`   Chain:        Radius (${CHAIN_ID})`);
  console.log(`   Lighthouse:   ${LIGHTHOUSE_URL}`);
  console.log(`   Relay:        ${RELAY_URL}`);
  console.log(`   Directory:    ${DIRECTORY_URL}`);
  console.log(`   SBC:          ${SBC}`);
  console.log(`   EntryPoint:   ${ENTRY_POINT}`);
  console.log(`   Factory:      ${FACTORY}`);
}
