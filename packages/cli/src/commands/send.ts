/**
 * simple send <to> <amount> [--desc "reason"] [--json]
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL, DIRECTORY_URL } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";
import type { Hex } from "viem";

async function resolveRecipient(to: string, json: boolean): Promise<string> {
  if (to.startsWith("0x") && to.length === 42) return to;

  const name = to.startsWith("@") ? to.slice(1) : to;
  const res = await fetch(`${DIRECTORY_URL}/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });

  if (!res.ok) fail(json, `Directory: ${res.statusText}`);
  const data = (await res.json()) as { routes: { destination: string }[] };
  if (!data.routes?.length) fail(json, "No routes for recipient");

  if (!json) console.log(`📍 Resolved ${to} → ${data.routes[0].destination}`);
  return data.routes[0].destination;
}

export async function send(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      desc: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const creds = loadCredentials(store);
  if (!creds) fail(json, "No wallet found. Run 'simple onboard' first.");

  if (positionals.length < 2) fail(json, "Usage: simple send <to> <amount> [--desc \"reason\"]");

  const [rawTo, amountStr] = positionals;
  const description = values.desc as string | undefined;

  const to = await resolveRecipient(rawTo, json);
  if (!json) console.log(`📤 Sending $${amountStr} to ${to.slice(0, 10)}...`);

  // Step 1: Propose
  const proposeRes = await fetch(`${LIGHTHOUSE_URL}/send/propose`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: creds!.eoa,
      to,
      amount: amountStr,
      description: description ?? `CLI send to ${rawTo}`,
    }),
  });

  const proposal = (await proposeRes.json()) as {
    ok: boolean; mode?: string; sessionId?: string; userOpHash?: string;
    approveUrl?: string; reason?: string; hint?: string;
  };

  if (!proposal.ok) fail(json, proposal.reason ?? proposal.hint ?? "Propose failed");

  if (proposal.mode === "approval") {
    succeed(json, { mode: "approval", sessionId: proposal.sessionId, approveUrl: proposal.approveUrl });
    console.log(`\n⏳ Requires human approval.`);
    console.log(`   Share this URL with your sponsor:`);
    console.log(`   ${proposal.approveUrl}`);
    console.log(`\n   Poll: GET ${LIGHTHOUSE_URL}/approve/${proposal.sessionId}/status`);
    return;
  }

  // Step 2: Sign
  const account = privateKeyToAccount(creds!.privateKey as Hex);
  const signature = await account.signMessage({ message: { raw: proposal.userOpHash as Hex } });

  // Step 3: Execute
  const execRes = await fetch(`${LIGHTHOUSE_URL}/send/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: proposal.sessionId, signature }),
  });

  const result = (await execRes.json()) as { ok: boolean; txHash?: string; explorer?: string; reason?: string };

  if (!result.ok) fail(json, result.reason ?? "Execute failed");

  succeed(json, { to, amount: amountStr, txHash: result.txHash, explorer: result.explorer });
  console.log(`✅ Sent $${amountStr}`);
  if (result.txHash) console.log(`   Tx: ${result.txHash}`);
  if (result.explorer) console.log(`   Explorer: ${result.explorer}`);
}
