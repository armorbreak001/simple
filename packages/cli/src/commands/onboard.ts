/**
 * simple onboard [--sponsor 0x...]
 *
 * Generate a local wallet and request funding.
 * The key is always generated locally — never server-generated.
 * If a wallet already exists, reuse it.
 */
import { parseArgs } from "node:util";
import { generateWallet, LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, saveCredentials, loadCredentials, walletExists } from "../store.js";

export async function onboard(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      sponsor: { type: "string" },
    },
    allowPositionals: true,
    strict: false,
  });

  const store = (values.store as string | undefined) ?? resolveStore(args);
  const sponsor = values.sponsor as string | undefined;

  console.log("🤖 Simple Wallet — Onboard\n");

  // Check for existing wallet
  const existing = walletExists(store);
  if (existing) {
    console.log("✅ Existing wallet found");
    console.log(`   EOA: ${existing.eoa}`);
    console.log(`   SA:  ${existing.smartAccount}`);
    console.log(`   Store: ${store}`);
    console.log(`\nRun 'simple balance' to check your funds.`);
    return;
  }

  // Always generate key locally
  console.log("🔑 Generating wallet locally...");
  const creds = await generateWallet();
  saveCredentials(store, creds);

  console.log(`   EOA: ${creds.eoa}`);
  console.log(`   SA:  ${creds.smartAccount}`);

  // Register with lighthouse (sends address, never the key)
  console.log(`\n📡 Registering and requesting funding...`);
  try {
    const url = sponsor
      ? `${LIGHTHOUSE_URL}/agent?sponsor=${sponsor}`
      : `${LIGHTHOUSE_URL}/agent`;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: creds.eoa }),
    });
    const body = (await res.json()) as {
      ok: boolean;
      funded?: string;
      reason?: string;
    };

    if (body.ok) {
      const amt = body.funded ? `$${(Number(body.funded) / 1e6).toFixed(2)}` : "";
      console.log(`✅ Registered and funded${amt ? ` (${amt})` : ""}`);
    } else if (body.reason === "already_funded") {
      console.log("ℹ️  Already funded");
    } else {
      console.log(`⚠️  ${body.reason ?? "funding failed"}`);
    }
  } catch (e) {
    console.log(`⚠️  Registration/funding unavailable: ${(e as Error).message?.slice(0, 60)}`);
  }

  console.log(`\n   Store: ${store}`);
  console.log(`🔑 Private key stored locally (never sent to any server).`);
  console.log(`\nRun 'simple balance' to check your funds.`);
}
