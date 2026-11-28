/**
 * simple onboard [--sponsor 0x...]
 *
 * Generate a funded wallet. If one already exists, reuse it.
 */
import { generateWallet, LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, saveCredentials, loadCredentials, walletExists } from "../store.js";

export async function onboard(args: string[]): Promise<void> {
  const store = resolveStore(args);
  const sponsorIdx = args.indexOf("--sponsor");
  const sponsor = sponsorIdx >= 0 ? args[sponsorIdx + 1] : undefined;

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

  // Try the one-call /agent endpoint first
  console.log("📡 Requesting funded wallet...");
  try {
    const url = sponsor
      ? `${LIGHTHOUSE_URL}/agent?sponsor=${sponsor}`
      : `${LIGHTHOUSE_URL}/agent`;

    const res = await fetch(url, { method: "POST" });
    const body = (await res.json()) as {
      ok: boolean;
      wallet?: { privateKey: string; eoa: string; address: string };
      funded?: string;
      reason?: string;
    };

    if (body.ok && body.wallet) {
      const creds = await import("@simple/agent").then((m) =>
        m.walletFromKey(body.wallet!.privateKey as `0x${string}`),
      );
      saveCredentials(store, creds);

      console.log(`✅ Wallet created and funded`);
      console.log(`   EOA: ${creds.eoa}`);
      console.log(`   SA:  ${creds.smartAccount}`);
      console.log(`   Funded: ${body.funded}`);
      console.log(`   Store: ${store}`);
      console.log(`\n🔑 Private key stored securely (never printed).`);
      return;
    }

    // /agent failed — fall back to manual path
    console.log(`⚠️  /agent: ${body.reason ?? "unavailable"}. Trying manual path...`);
  } catch {
    console.log("⚠️  /agent unavailable. Trying manual path...");
  }

  // Manual path: generate key + call /fund
  console.log("🔑 Generating wallet locally...");
  const creds = await generateWallet();
  saveCredentials(store, creds);

  console.log(`   EOA: ${creds.eoa}`);
  console.log(`   SA:  ${creds.smartAccount}`);

  const fundBody: Record<string, string> = { address: creds.eoa };
  if (sponsor) fundBody.sponsor = sponsor;

  console.log(`\n📡 Requesting funding...`);
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/fund`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fundBody),
    });
    const body = (await res.json()) as {
      ok: boolean;
      amount?: string;
      txHash?: string;
      reason?: string;
    };

    if (body.ok) {
      const amt = body.amount ? `$${(Number(body.amount) / 1e6).toFixed(2)}` : "";
      console.log(`✅ Funded${amt ? ` (${amt})` : ""}`);
    } else if (body.reason === "already_funded") {
      console.log("ℹ️  Already funded");
    } else {
      console.log(`⚠️  ${body.reason ?? "funding failed"}`);
    }
  } catch (e) {
    console.log(`⚠️  Funding unavailable: ${(e as Error).message?.slice(0, 60)}`);
  }

  console.log(`\n   Store: ${store}`);
  console.log(`🔑 Private key stored securely (never printed).`);
  console.log(`\nRun 'simple balance' to check your funds.`);
}
