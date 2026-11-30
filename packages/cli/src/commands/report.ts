/**
 * simple report <message> [--type error|suggestion|metric] [--json]
 */
import { parseArgs } from "node:util";
import { createRadiusFetch } from "radius-sdk/client";
import { LIGHTHOUSE_URL } from "@s-i-m-p-l-e/agent";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function report(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple report <message> [options]

  Submit feedback, bug reports, or metrics to the lighthouse.

  Costs $0.001 per report (paid automatically from your wallet via x402).
  Accepted reports earn bounties: $0.001–$0.02 (1×–20× the submission cost).
  The faucet gives you $0.01 — enough for 10 reports.

  ARGUMENTS
    <message>  Your feedback (can be multiple words)

  OPTIONS
    --type <type>   Report type: suggestion, error, or metric (default: suggestion)
    --store <path>  Override wallet store
    --json          Machine-readable JSON output

  EXAMPLES
    simple report "Send command is slow"
    simple report "Balance shows wrong amount" --type error
`);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      type: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const creds = loadCredentials(store);
  const type = (values.type as string | undefined) ?? "suggestion";

  const message = positionals.join(" ");
  if (!message) fail(json, "Usage: simple report <message> [--type error|suggestion|metric]");

  // Try plain fetch first (fast, <2s when x402 gate is off).
  // Only use x402-aware createRadiusFetch if the server returns 402 (#60: was 51-66s
  // because createRadiusFetch setup is expensive even when x402 is off).
  const reportBody = JSON.stringify({
    agent: creds?.eoa ?? "cli-anonymous",
    type,
    message,
    context: { source: "simple-cli" },
  });

  let res: Response;
  try {
    res = await fetch(`${LIGHTHOUSE_URL}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: reportBody,
    });
  } catch (err) {
    fail(json, `Report failed: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  // If the server gates with x402, retry with the payment-aware fetch
  if (res.status === 402 && creds?.privateKey) {
    try {
      const doFetch = createRadiusFetch({ signer: creds.privateKey, network: "mainnet", maxPerRequest: "$0.01" });
      res = await doFetch(`${LIGHTHOUSE_URL}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: reportBody,
      });
    } catch (err) {
      fail(json, `Report payment failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }

  if (res.status === 402) {
    fail(json, "Report requires a $0.001 payment but the wallet could not pay (fund your EOA with SBC and retry).");
    return;
  }

  const body = (await res.json()) as { ok: boolean; id?: string };
  if (!body.ok) fail(json, "Report failed");

  succeed(json, { id: body.id, type, message });
  console.log(`✅ Report submitted (${type}): ${body.id ?? "sent"}`);
}
