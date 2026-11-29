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

  // Route through an x402-aware fetch. When the lighthouse gates /report with a
  // $0.001 submission cost (#52), this transparently signs the payment and retries.
  // When the gate is off, the first response is 200 and nothing is paid — pure
  // pass-through. "$0.01" is a safety ceiling; a report costs $0.001.
  const doFetch = creds?.privateKey
    ? createRadiusFetch({ signer: creds.privateKey, network: "mainnet", maxPerRequest: "$0.01" })
    : fetch;

  let res: Response;
  try {
    res = await doFetch(`${LIGHTHOUSE_URL}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: creds?.eoa ?? "cli-anonymous",
        type,
        message,
        context: { source: "simple-cli" },
      }),
    });
  } catch (err) {
    fail(json, `Report payment failed: ${err instanceof Error ? err.message : String(err)}`);
    return;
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
