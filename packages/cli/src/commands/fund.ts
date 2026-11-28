/**
 * simple fund <addr1> [addr2 ...] <amount> [--json]
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL } from "@superdupersimple/agent";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function fund(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple fund <addr1> [addr2 ...] <amount> [options]

  Batch fund child agent wallets from your SA.

  ARGUMENTS
    <addr>    One or more recipient EOA addresses
    <amount>  Dollar amount per recipient

  OPTIONS
    --store <path>  Override wallet store
    --json          Machine-readable JSON output

  EXAMPLES
    simple fund 0xabc...123 0.05
    simple fund 0xabc...123 0xdef...456 0.03 --json
`);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    options: { store: { type: "string" }, json: { type: "boolean" } },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const creds = loadCredentials(store);
  if (!creds) fail(json, "No wallet found. Run 'simple onboard' first.");

  if (positionals.length < 2) fail(json, "Usage: simple fund <addr1> [addr2 ...] <amount>");

  const amount = positionals[positionals.length - 1];
  const addresses = positionals.slice(0, -1);

  if (!json) console.log(`💸 Funding ${addresses.length} agents at $${amount} each from your SA\n`);

  const recipients = addresses.map((a) => ({ address: a, amount }));

  // Sign the batch fund request (required by lighthouse for security)
  const { privateKeyToAccount } = await import("viem/accounts");
  const account = privateKeyToAccount(creds!.privateKey);
  const recipientAddrs = recipients.map(r => r.address).join(",");
  const message = `Simple: Fund batch\nFrom: ${creds!.eoa.toLowerCase()}\nRecipients: ${recipientAddrs}`;
  const signature = await account.signMessage({ message });

  const res = await fetch(`${LIGHTHOUSE_URL}/fund/batch/self`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: creds!.eoa, recipients, signature }),
  });

  const body = (await res.json()) as {
    ok: boolean;
    funded?: number;
    total?: number;
    results?: { address: string; ok: boolean; amount: string }[];
    reason?: string;
    balance?: string;
    requested?: string;
  };

  if (!body.ok) fail(json, body.reason ?? "fund failed", { balance: body.balance, requested: body.requested });

  succeed(json, { funded: body.funded, total: body.total, results: body.results });

  console.log(`✅ Funded ${body.funded}/${body.total}`);
  for (const r of body.results ?? []) {
    console.log(`   ${r.address.slice(0, 10)}... $${r.amount} ${r.ok ? "✅" : "❌"}`);
  }
}
