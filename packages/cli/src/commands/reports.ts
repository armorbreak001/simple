/**
 * simple reports [--json]
 *
 * Fetch your submitted reports from the lighthouse.
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function reports(args: string[]): Promise<void> {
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

  const res = await fetch(`${LIGHTHOUSE_URL}/reports/mine?agent=${creds!.eoa}`);

  if (!res.ok) {
    // Endpoint may not exist yet — degrade gracefully
    if (res.status === 404) {
      succeed(json, { reports: [], note: "/reports/mine endpoint not available" });
      console.log("   ⚠️  /reports/mine endpoint not available on this lighthouse version.");
      return;
    }
    fail(json, `HTTP ${res.status}: ${res.statusText}`);
  }

  const body = (await res.json()) as {
    ok: boolean;
    reports?: { id: string; type: string; message: string; created_at: string }[];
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
    console.log(`   ${r.id}  [${r.type}]  ${r.created_at}`);
    console.log(`     ${r.message}`);
    console.log("");
  }
}
