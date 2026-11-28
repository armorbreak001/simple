/**
 * simple send <to> <amount> [--desc "reason"] [--direct] [--json]
 *
 * Default: direct relay path via SDK sendSbc() (2-3s).
 * Falls back to lighthouse propose/execute if:
 *   - Direct send fails (relay error, paymaster issue)
 *   - The account needs approval (no grant / budget exceeded)
 *
 * --direct   Force direct relay path only (skip lighthouse fallback)
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL, DIRECTORY_URL, type AgentCredentials } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";
import type { Hex } from "viem";

async function resolveRecipient(to: string, json: boolean): Promise<string> {
  if (to.startsWith("0x") && to.length === 42) {
    // Plain address: derive the SA so funds land in the recipient's smart account
    // (not their EOA, which may not be monitored)
    try {
      const { deriveSmartAccount } = await import("@simple/agent");
      const sa = await deriveSmartAccount(to as Hex);
      if (sa && sa !== to) {
        if (!json) console.log(`📍 ${to.slice(0, 12)}... → SA ${sa.slice(0, 12)}...`);
        return sa;
      }
    } catch {
      // If SA derivation fails (e.g., not a Simple user), send to the address as-is
    }
    return to;
  }

  const name = to.startsWith("@") ? to.slice(1) : to;
  const res = await fetch(`${DIRECTORY_URL}/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });

  if (!res.ok) fail(json, `Directory: ${res.statusText}`);
  const data = (await res.json()) as { routes: { destination: string }[] };
  if (!data.routes?.length) fail(json, "No routes for recipient");

  // Directory returns the EOA. Derive the SA so funds land in the recipient's
  // smart account (where their balance is tracked).
  const destination = data.routes[0].destination;
  try {
    const { deriveSmartAccount } = await import("@simple/agent");
    const sa = await deriveSmartAccount(destination as Hex);
    if (!json) console.log(`📍 Resolved ${to} → ${sa.slice(0, 12)}... (SA of ${destination.slice(0, 12)}...)`);
    return sa;
  } catch {
    if (!json) console.log(`📍 Resolved ${to} → ${destination}`);
    return destination;
  }
}

/** Direct relay path: SDK sendSbc() — 2-3 seconds, no lighthouse involved */
async function sendDirect(
  creds: AgentCredentials,
  to: Hex,
  amountDollars: string,
  json: boolean,
): Promise<{ ok: boolean; submitted: boolean; txHash?: string; userOpHash?: string; pending?: boolean; error?: string }> {
  try {
    const { sendSbc } = await import("@simple/agent");
    const amountMicro = BigInt(Math.round(Number(amountDollars) * 1e6));
    if (!json) console.log("   ⚡ Direct relay path...");
    const result = await sendSbc(creds, to, amountMicro);
    return {
      ok: result.confirmed,
      submitted: true,
      txHash: result.txHash,
      userOpHash: result.userOpHash,
      pending: result.pending,
    };
  } catch (e) {
    return { ok: false, submitted: false, error: (e as Error).message };
  }
}

/** Lighthouse path: propose → sign → execute — handles approval flows */
async function sendViaLighthouse(
  creds: AgentCredentials,
  to: string,
  amountStr: string,
  description: string,
  json: boolean,
): Promise<{ ok: boolean; txHash?: string; mode?: string; approveUrl?: string; sessionId?: string; reason?: string }> {
  if (!json) console.log("   🏠 Lighthouse path...");

  const proposeRes = await fetch(`${LIGHTHOUSE_URL}/send/propose`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: creds.eoa, to, amount: amountStr, description }),
  });

  const proposal = (await proposeRes.json()) as {
    ok: boolean; mode?: string; sessionId?: string; userOpHash?: string;
    approveUrl?: string; reason?: string; hint?: string;
  };

  if (!proposal.ok) return { ok: false, reason: proposal.reason ?? proposal.hint };

  if (proposal.mode === "approval") {
    return { ok: true, mode: "approval", approveUrl: proposal.approveUrl, sessionId: proposal.sessionId };
  }

  // Sign and execute
  const account = privateKeyToAccount(creds.privateKey as Hex);
  const signature = await account.signMessage({ message: { raw: proposal.userOpHash as Hex } });

  const execRes = await fetch(`${LIGHTHOUSE_URL}/send/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: proposal.sessionId, signature }),
  });

  const result = (await execRes.json()) as { ok: boolean; txHash?: string; reason?: string };
  return { ok: result.ok, txHash: result.txHash, reason: result.reason };
}

export async function send(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      desc: { type: "string" },
      json: { type: "boolean" },
      direct: { type: "boolean" },
    },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const directOnly = !!values.direct;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const creds = loadCredentials(store);
  if (!creds) fail(json, "No wallet found. Run 'simple onboard' first.");

  if (positionals.length < 2) fail(json, "Usage: simple send <to> <amount> [--desc \"reason\"]");

  const [rawTo, amountStr] = positionals;

  // Validate amount before making any network calls
  // Reject strings like "1abc" that parseFloat would silently truncate to 1
  if (!/^\d+(\.\d+)?$/.test(amountStr)) fail(json, `Invalid amount: "${amountStr}". Must be a number (e.g. 0.50 or 5).`);
  const dollars = parseFloat(amountStr);
  if (isNaN(dollars) || dollars <= 0) fail(json, `Invalid amount: "${amountStr}". Must be a positive number.`);
  if (dollars > 100) fail(json, `Amount $${amountStr} exceeds $100 single-send limit.`);

  const description = (values.desc as string | undefined) ?? "";

  const to = await resolveRecipient(rawTo, json);
  if (!json) console.log(`📤 Sending $${amountStr} to ${to.slice(0, 10)}...`);

  // Try direct relay path first (fast, 2-3s)
  const t0 = Date.now();
  const directResult = await sendDirect(creds!, to as Hex, amountStr, json);
  const directMs = Date.now() - t0;

  if (directResult.ok) {
    succeed(json, { to, amount: amountStr, txHash: directResult.txHash, method: "direct", ms: directMs });
    if (!json) {
      console.log(`✅ Sent $${amountStr} (direct, ${(directMs / 1000).toFixed(1)}s)`);
      if (directResult.txHash) console.log(`   Tx: ${directResult.txHash}`);
    }
    return;
  }

  // If the UserOp was submitted (on-chain), NEVER retry — that would double-send.
  // This covers receipt timeouts: the tx is pending, not failed.
  if (directResult.submitted) {
    if (directResult.pending) {
      succeed(json, { to, amount: amountStr, userOpHash: directResult.userOpHash, method: "direct", status: "pending", ms: directMs });
      if (!json) {
        console.log(`⏳ Sent $${amountStr} — submitted but receipt is still pending.`);
        console.log(`   UserOp: ${directResult.userOpHash}`);
        console.log(`   The transaction will confirm shortly. Do NOT retry.`);
      }
    } else {
      fail(json, `Send reverted on-chain: ${directResult.error}`, { userOpHash: directResult.userOpHash, method: "direct" });
    }
    return;
  }

  // Direct genuinely failed (never submitted) — fall back to lighthouse (unless --direct)
  if (directOnly) {
    fail(json, `Direct send failed: ${directResult.error}`, { method: "direct" });
  }

  if (!json) console.log(`   ⚠️  Direct failed: ${directResult.error?.slice(0, 60)}`);

  const t1 = Date.now();
  const lhResult = await sendViaLighthouse(creds!, to, amountStr, description, json);
  const lhMs = Date.now() - t1;

  if (lhResult.mode === "approval") {
    succeed(json, { mode: "approval", sessionId: lhResult.sessionId, approveUrl: lhResult.approveUrl });
    if (!json) {
      console.log(`\n⏳ Requires human approval.`);
      console.log(`   Share this URL with your sponsor:`);
      console.log(`   ${lhResult.approveUrl}`);
    }
    return;
  }

  if (!lhResult.ok) fail(json, lhResult.reason ?? "Send failed via both paths");

  succeed(json, { to, amount: amountStr, txHash: lhResult.txHash, method: "lighthouse", ms: lhMs });
  if (!json) {
    console.log(`✅ Sent $${amountStr} (via lighthouse, ${(lhMs / 1000).toFixed(1)}s)`);
    if (lhResult.txHash) console.log(`   Tx: ${lhResult.txHash}`);
  }
}
