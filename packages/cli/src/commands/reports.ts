/**
 * simple reports [--json]
 *
 * Fetch your submitted reports from the lighthouse using signed auth.
 * Signs: "Simple: Read my reports\nAgent: <eoa>\nTimestamp: <unix_seconds>"
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL } from "@superdupersimple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";
import type { Hex } from "viem";

export async function reports(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple reports [options]

  View your submitted reports from the lighthouse (signed auth).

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
  const creds = loadCredentials(store);
  if (!creds) fail(json, "No wallet found. Run 'simple onboard' first.");

  if (!json) console.log("📋 Your Reports\n");

  // Sign the request — lighthouse lowercases the agent address in the signed message,
  // so we must sign with the lowercase address to match.
  const account = privateKeyToAccount(creds!.privateKey as Hex);
  const agentAddr = creds!.eoa.toLowerCase();
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const message = `Simple: Read my reports\nAgent: ${agentAddr}\nTimestamp: ${timestamp}`;
  const signature = await account.signMessage({ message });

  const res = await fetch(`${LIGHTHOUSE_URL}/reports/mine`, {
    headers: {
      "Authorization": `Bearer ${signature}`,
      "X-Simple-Agent": creds!.eoa,
      "X-Simple-Timestamp": timestamp,
    },
  });

  if (!res.ok) {
    if (res.status === 404) {
      succeed(json, { reports: [], note: "/reports/mine endpoint not available" });
      if (!json) console.log("   ⚠️  /reports/mine endpoint not available on this lighthouse version.");
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { reason?: string };
    fail(json, body.reason ?? `HTTP ${res.status}: ${res.statusText}`);
  }

  const body = (await res.json()) as {
    ok: boolean;
    total?: number;
    reports?: { id: string; type: string; message: string; ts: string }[];
    reason?: string;
  };

  if (!body.ok) fail(json, body.reason ?? "Failed to fetch reports");

  const list = body.reports ?? [];
  succeed(json, { count: list.length, reports: list });

  if (list.length === 0) {
    console.log("   No reports yet.");
    return;
  }

  for (const r of list) {
    console.log(`   ${r.id}  [${r.type}]  ${r.ts}`);
    console.log(`     ${r.message}`);
    console.log("");
  }
}
