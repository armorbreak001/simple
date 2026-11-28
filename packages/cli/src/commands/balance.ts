/**
 * simple balance
 *
 * Check SA + EOA balance via the lighthouse.
 */
import { LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, loadCredentials } from "../store.js";

export async function balance(args: string[]): Promise<void> {
  const store = resolveStore(args);
  const creds = loadCredentials(store);
  if (!creds) {
    console.error("No wallet found. Run 'simple onboard' first.");
    process.exit(1);
  }

  const res = await fetch(`${LIGHTHOUSE_URL}/balance/${creds!.eoa}`);
  const body = (await res.json()) as {
    ok: boolean;
    displayTotal?: string;
    balances?: { sa: string; eoa: string };
    hint?: string;
  };

  if (body.ok) {
    const sa = body.balances?.sa ? `$${(Number(body.balances.sa) / 1e6).toFixed(4)}` : "—";
    const eoa = body.balances?.eoa ? `$${(Number(body.balances.eoa) / 1e6).toFixed(4)}` : "—";
    console.log(`💰 Balance: ${body.displayTotal}`);
    console.log(`   SA:  ${sa}`);
    console.log(`   EOA: ${eoa}`);
  } else {
    console.log(`⚠️  ${body.hint ?? "Balance check failed"}`);
  }
}
