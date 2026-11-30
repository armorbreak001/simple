/**
 * simple onboard [--sponsor 0x...] [--json]
 *
 * Generate a local wallet and request funding.
 * The key is always generated locally — never server-generated.
 */
import { parseArgs } from "node:util";
import { generateWallet, LIGHTHOUSE_URL } from "@s-i-m-p-l-e/agent";
import { resolveStore, saveCredentials, walletExists, isFileOnly, storageMode } from "../store.js";
import { succeed } from "../output.js";

/**
 * @param opts.exit  When false, onboard runs as a sub-step: it never calls
 *   process.exit and, in --json mode, emits no stdout (so a caller like
 *   `simple test --json` can keep running and print its own single JSON line).
 *   Defaults to true, preserving standalone-CLI behavior. (#84)
 */
export async function onboard(args: string[], opts: { exit?: boolean } = {}): Promise<void> {
  const exitWhenDone = opts.exit !== false;
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple onboard [options]

  Generate a local wallet and get funded from the faucet.

  OPTIONS
    --sponsor <addr>  Sponsor address (parent-funded onboarding)
    --store <path>    Override wallet store
    --store-file      Force file storage (skip OS keychain)
    --json            Machine-readable JSON output

  EXAMPLES
    simple onboard
    simple onboard --sponsor 0x1234...abcd
    simple onboard --store /tmp/my-agent --store-file
`);
    return;
  }
  const { values } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      sponsor: { type: "string" },
      json: { type: "boolean" },
      "store-file": { type: "boolean" },
    },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const forceFile = !!values["store-file"] || isFileOnly(args);
  const sponsor = values.sponsor as string | undefined;

  // Check for existing wallet
  const existing = walletExists(store);
  if (existing) {
    // In --json mode succeed() prints one line and exits; skip it entirely when
    // running as a sub-step (exit:false) so the caller keeps control of stdout.
    if (exitWhenDone) succeed(json, { existing: true, eoa: existing.eoa, smartAccount: existing.smartAccount, store });
    if (!json) {
      console.log("🤖 Simple Wallet — Onboard\n");
      console.log("✅ Existing wallet found");
      console.log(`   EOA: ${existing.eoa}`);
      console.log(`   SA:  ${existing.smartAccount}`);
      console.log(`   Store: ${store}`);
      console.log(`\nRun 'simple balance' to check your funds.`);
    }
    return;
  }

  if (!json) console.log("🤖 Simple Wallet — Onboard\n");
  if (!json) console.log("🔑 Generating wallet locally...");
  const creds = await generateWallet();
  const { keychain } = saveCredentials(store, creds, forceFile);

  if (!json) {
    console.log(`   EOA: ${creds.eoa}`);
    console.log(`   SA:  ${creds.smartAccount}`);
  }

  // Register with lighthouse (sends address, never the key)
  if (!json) console.log(`\n📡 Registering and requesting funding...`);
  let funded: string | undefined;
  let fundError: string | undefined;
  try {
    const url = sponsor ? `${LIGHTHOUSE_URL}/agent?sponsor=${sponsor}` : `${LIGHTHOUSE_URL}/agent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: creds.eoa }),
    });
    const body = (await res.json()) as { ok: boolean; funded?: string; reason?: string };

    if (body.ok) {
      funded = body.funded;
      if (!json) {
        // body.funded is already a formatted dollar string like "$0.50"
        const amt = body.funded ?? "";
        // Detect silent faucet rate limit: API may return ok=true with $0
        // funding when rate-limited, causing misleading "funded" message (#104)
        const fundedNum = parseFloat(amt.replace(/[^0-9.]/g, ""));
        if (amt && fundedNum > 0) {
          console.log(`✅ Registered and funded (${amt})`);
        } else if (body.reason) {
          // API returned ok but with a reason hint (likely rate limited)
          fundError = `rate limited: ${body.reason}`;
          funded = undefined;
          console.log(`⚠️  Registered but not funded — ${body.reason}`);
        } else {
          console.log(`✅  Registered (funding pending or empty)`);
        }
      }
    } else if (body.reason === "already_funded") {
      funded = "already_funded";
      if (!json) console.log("ℹ️  Already funded");
    } else {
      fundError = body.reason ?? "funding failed";
      if (!json) console.log(`⚠️  ${fundError}`);
    }
  } catch (e) {
    fundError = (e as Error).message?.slice(0, 60);
    if (!json) console.log(`⚠️  Registration/funding unavailable: ${fundError}`);
  }

  const mode = storageMode(store);
  // In --json mode this prints one line and exits; skip it when run as a sub-step.
  if (exitWhenDone) succeed(json, { existing: false, eoa: creds.eoa, smartAccount: creds.smartAccount, store, storage: mode, funded, fundError });

  if (!json) {
    console.log(`\n   Store: ${store}`);
    console.log(`🔑 Private key: ${keychain ? `OS keychain (${mode})` : "wallet.json (0600)"}`);
    if (!keychain && !forceFile) console.log(`   ℹ️  Using encrypted file storage (wallet.json, 0600) — no OS keychain on this system.`);
    console.log(`\nRun 'simple balance' to check your funds.`);
  }
}
