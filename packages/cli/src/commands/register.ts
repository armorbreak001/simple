/**
 * simple register [--address 0x...]
 *
 * Register a parent-funded wallet (no faucet drip).
 */
import { LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, loadCredentials } from "../store.js";

export async function register(args: string[]): Promise<void> {
  const store = resolveStore(args);

  const addrIdx = args.indexOf("--address");
  let address = addrIdx >= 0 ? args[addrIdx + 1] : undefined;

  if (!address) {
    const creds = loadCredentials(store)!;
    if (!creds) {
      console.error("No wallet found. Use --address or run 'simple onboard' first.");
      process.exit(1);
    }
    address = creds.eoa;
  }

  console.log(`📡 Registering ${address.slice(0, 10)}...`);

  const res = await fetch(`${LIGHTHOUSE_URL}/agent/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address }),
  });

  const body = (await res.json()) as {
    ok: boolean;
    wallet?: { eoa: string; smartAccount: string };
    funded?: string;
    reason?: string;
  };

  if (body.ok) {
    console.log(`✅ Registered`);
    if (body.wallet) {
      console.log(`   EOA: ${body.wallet.eoa}`);
      console.log(`   SA:  ${body.wallet.smartAccount}`);
    }
    if (body.funded) console.log(`   Balance: ${body.funded}`);
  } else {
    console.error(`❌ ${body.reason ?? "registration failed"}`);
  }
}
