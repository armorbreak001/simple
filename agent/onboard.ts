#!/usr/bin/env npx tsx
/**
 * Agent Self-Onboarding — secure version.
 *
 * Generates a wallet, stores it in the agent's persistent store,
 * requests lighthouse funding, and prints ONLY public addresses.
 * The private key never appears in stdout or logs.
 *
 * Usage:
 *   npx tsx agent/onboard.ts --store <path>
 *   npx tsx agent/onboard.ts --store <path> --sponsor 0x...
 *
 * The --store path is the agent's persistent data directory.
 * If a wallet already exists there, it's reused (no new key generated).
 */
import { generateWallet, saveWallet, loadWallet, walletExists } from "./lib/agent-wallet";

function parseArgs(): { store: string; sponsor?: string } {
  const args = process.argv.slice(2);
  let store = "";
  let sponsor: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--store" && args[i + 1]) store = args[++i];
    else if (args[i] === "--sponsor" && args[i + 1]) sponsor = args[++i];
    else if (!store) store = args[i]; // positional fallback for store path
  }

  if (!store) {
    console.error("Usage: npx tsx agent/onboard.ts --store <path> [--sponsor 0x...]");
    process.exit(1);
  }
  return { store, sponsor };
}

const LIGHTHOUSE_URL = "https://simple-lighthouse.brale-net.workers.dev";

async function main() {
  const { store, sponsor } = parseArgs();

  console.log("🤖 Agent Self-Onboarding\n");

  // Check for existing wallet
  const existing = walletExists(store);
  let eoa: string;
  let radius: string;

  if (existing) {
    console.log("✅ Existing wallet found in store");
    console.log(`   EOA:    ${existing.eoa}`);
    console.log(`   Radius: ${existing.radius}`);
    eoa = existing.eoa;
    radius = existing.radius;

    // Update sponsor if provided and different
    if (sponsor && sponsor !== existing.sponsor) {
      const creds = loadWallet(store);
      if (creds) {
        creds.sponsor = sponsor;
        saveWallet(store, creds);
        console.log(`   Sponsor updated: ${sponsor}`);
      }
    }
  } else {
    console.log("🔑 Generating new wallet (key stored securely, never printed)...");
    const creds = await generateWallet(sponsor);
    saveWallet(store, creds);
    eoa = creds.eoa;
    radius = creds.radius;
    console.log(`✅ Wallet created and saved to store`);
    console.log(`   EOA:    ${eoa}`);
    console.log(`   Radius: ${radius}`);
  }

  // Request lighthouse funding
  const fundBody: Record<string, string> = { address: eoa };
  if (sponsor) fundBody.sponsor = sponsor;

  console.log(`\n📡 Requesting lighthouse funding${sponsor ? ` (sponsor: ${sponsor})` : ""}...`);
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/fund`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fundBody),
    });
    const body = (await res.json()) as {
      ok: boolean;
      txHash?: string;
      amount?: string;
      reason?: string;
    };

    if (body.ok) {
      const amt = body.amount ? `$${(Number(body.amount) / 1e6).toFixed(2)}` : "";
      console.log(`✅ Funded${amt ? ` (${amt})` : ""}  tx: ${body.txHash}`);
    } else if (body.reason === "already_funded") {
      console.log("ℹ️  Already funded");
    } else {
      console.warn(`⚠️  Declined: ${body.reason}`);
    }
  } catch (e) {
    console.warn(`⚠️  Lighthouse unreachable: ${(e as Error).message?.slice(0, 80)}`);
  }

  console.log("\n" + "─".repeat(50));
  console.log("AGENT READY");
  console.log(`  Address:  ${radius}`);
  console.log(`  Store:    ${store}`);
  if (sponsor) console.log(`  Sponsor:  ${sponsor}`);
  console.log("─".repeat(50));
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
