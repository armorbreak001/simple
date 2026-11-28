/**
 * simple send <to> <amount> [--desc "reason"]
 *
 * Send SBC to an address or @username via /send/propose.
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL, DIRECTORY_URL } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { resolveStore, loadCredentials } from "../store.js";
import type { Hex } from "viem";

async function resolveRecipient(to: string): Promise<string> {
  if (to.startsWith("0x") && to.length === 42) return to;

  const name = to.startsWith("@") ? to.slice(1) : to;
  const res = await fetch(`${DIRECTORY_URL}/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });

  if (!res.ok) throw new Error(`Directory: ${res.statusText}`);
  const data = (await res.json()) as { routes: { destination: string }[] };
  if (!data.routes?.length) throw new Error("No routes for recipient");

  console.log(`📍 Resolved ${to} → ${data.routes[0].destination}`);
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

  const store = (values.store as string | undefined) ?? resolveStore(args);
  const creds = loadCredentials(store);
  if (!creds) {
    console.error("No wallet found. Run 'simple onboard' first.");
    process.exit(1);
    return;
  }

  if (positionals.length < 2) {
    console.error("Usage: simple send <to> <amount> [--desc \"reason\"]");
    process.exit(1);
  }

  const [rawTo, amountStr] = positionals;
  const description = values.desc;

  const to = await resolveRecipient(rawTo);
  console.log(`📤 Sending $${amountStr} to ${to.slice(0, 10)}...`);

  // Step 1: Propose
  const proposeRes = await fetch(`${LIGHTHOUSE_URL}/send/propose`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: creds.eoa,
      to,
      amount: amountStr,
      description: description ?? `CLI send to ${rawTo}`,
    }),
  });

  const proposal = (await proposeRes.json()) as {
    ok: boolean;
    mode?: string;
    sessionId?: string;
    userOpHash?: string;
    approveUrl?: string;
    reason?: string;
    hint?: string;
  };

  if (!proposal.ok) {
    console.error(`❌ Propose failed: ${proposal.reason ?? proposal.hint ?? "unknown"}`);
    process.exit(1);
  }

  if (proposal.mode === "approval") {
    console.log(`\n⏳ Requires human approval.`);
    console.log(`   Share this URL with your sponsor:`);
    console.log(`   ${proposal.approveUrl}`);
    console.log(`\n   Poll: GET ${LIGHTHOUSE_URL}/approve/${proposal.sessionId}/status`);
    return;
  }

  // Step 2: Sign
  const account = privateKeyToAccount(creds.privateKey as Hex);
  const signature = await account.signMessage({
    message: { raw: proposal.userOpHash as Hex },
  });

  // Step 3: Execute
  const execRes = await fetch(`${LIGHTHOUSE_URL}/send/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: proposal.sessionId, signature }),
  });

  const result = (await execRes.json()) as {
    ok: boolean;
    txHash?: string;
    explorer?: string;
    reason?: string;
  };

  if (result.ok) {
    console.log(`✅ Sent $${amountStr}`);
    if (result.txHash) console.log(`   Tx: ${result.txHash}`);
    if (result.explorer) console.log(`   Explorer: ${result.explorer}`);
  } else {
    console.error(`❌ Execute failed: ${result.reason ?? "unknown"}`);
    process.exit(1);
  }
}
