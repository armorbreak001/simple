/**
 * simple balance [--json]
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL } from "@superdupersimple/agent";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function balance(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple balance [options]

  Check your SA + EOA balance on Radius.

  OPTIONS
    --json          Machine-readable JSON output
    --store <path>  Override wallet store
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
  const creds = loadCredentials(store);
  if (!creds) fail(json, "No wallet found. Run 'simple onboard' first.");

  const res = await fetch(`${LIGHTHOUSE_URL}/balance/${creds!.eoa}`);
  const body = (await res.json()) as {
    ok: boolean;
    displayTotal?: string;
    balances?: { sa: string; eoa: string };
    hint?: string;
  };

  if (!body.ok) fail(json, body.hint ?? "Balance check failed");

  const sa = body.balances?.sa ? Number(body.balances.sa) : 0;
  const eoa = body.balances?.eoa ? Number(body.balances.eoa) : 0;

  succeed(json, {
    displayTotal: body.displayTotal,
    sa: { raw: sa, display: `$${(sa / 1e6).toFixed(4)}` },
    eoa: { raw: eoa, display: `$${(eoa / 1e6).toFixed(4)}` },
  });

  // Human output
  console.log(`💰 Balance: ${body.displayTotal}`);
  console.log(`   SA:  $${(sa / 1e6).toFixed(4)}`);
  console.log(`   EOA: $${(eoa / 1e6).toFixed(4)}`);
}
