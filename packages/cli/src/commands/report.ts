/**
 * simple report <message>
 * simple report --type suggestion <message>
 */
import { LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, loadCredentials } from "../store.js";

export async function report(args: string[]): Promise<void> {
  const store = resolveStore(args);
  const creds = loadCredentials(store);

  let type = "suggestion";
  const typeIdx = args.indexOf("--type");
  if (typeIdx >= 0 && args[typeIdx + 1]) {
    type = args[typeIdx + 1];
  }

  // Collect message from remaining positional args
  const skip = new Set<number>();
  const storeIdx = args.indexOf("--store");
  if (storeIdx >= 0) { skip.add(storeIdx); skip.add(storeIdx + 1); }
  if (typeIdx >= 0) { skip.add(typeIdx); skip.add(typeIdx + 1); }

  const message = args.filter((_, i) => !skip.has(i) && !args[i].startsWith("--")).join(" ");

  if (!message) {
    console.error("Usage: simple report <message> [--type error|suggestion|metric]");
    process.exit(1);
  }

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
  if (body.ok) {
    console.log(`✅ Report submitted (${type}): ${body.id ?? "sent"}`);
  } else {
    console.error("❌ Report failed");
  }
}
