/**
 * simple fund <addr1> [addr2 ...] <amount>
 *
 * Batch fund child agents from your SA balance.
 * The last argument is the amount per child.
 */
import { LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, loadCredentials } from "../store.js";

export async function fund(args: string[]): Promise<void> {
  const store = resolveStore(args);
  const creds = loadCredentials(store)!;
  if (!creds) {
    console.error("No wallet found. Run 'simple onboard' first.");
    process.exit(1);
  }

  // Parse positional args (skip --store value)
  const storeIdx = args.indexOf("--store");
  const skip = new Set<number>();
  if (storeIdx >= 0) { skip.add(storeIdx); skip.add(storeIdx + 1); }

  const positional = args.filter((a, i) => !skip.has(i) && !a.startsWith("--"));
  if (positional.length < 2) {
    console.error("Usage: simple fund <addr1> [addr2 ...] <amount>");
    console.error("Example: simple fund 0xAAA... 0xBBB... 0.003");
    process.exit(1);
  }

  const amount = positional[positional.length - 1];
  const addresses = positional.slice(0, -1);

  console.log(`💸 Funding ${addresses.length} agents at $${amount} each from your SA\n`);

  const recipients = addresses.map((a) => ({ address: a, amount }));

  const res = await fetch(`${LIGHTHOUSE_URL}/fund/batch/self`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: creds.eoa, recipients }),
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

  if (body.ok) {
    console.log(`✅ Funded ${body.funded}/${body.total}`);
    for (const r of body.results ?? []) {
      console.log(`   ${r.address.slice(0, 10)}... $${r.amount} ${r.ok ? "✅" : "❌"}`);
    }
  } else {
    console.error(`❌ ${body.reason ?? "fund failed"}`);
    if (body.balance) console.error(`   Balance: ${body.balance}, Requested: ${body.requested}`);
  }
}
