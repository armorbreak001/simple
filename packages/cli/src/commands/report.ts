/**
 * simple report <message> [--type error|suggestion|metric] [--json]
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function report(args: string[]): Promise<void> {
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

  const res = await fetch(`${LIGHTHOUSE_URL}/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agent: creds?.eoa ?? "cli-anonymous",
      type,
      message,
      context: { source: "simple-cli" },
    }),
  });

  const body = (await res.json()) as { ok: boolean; id?: string };
  if (!body.ok) fail(json, "Report failed");

  succeed(json, { id: body.id, type, message });
  console.log(`✅ Report submitted (${type}): ${body.id ?? "sent"}`);
}
