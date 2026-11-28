/**
 * simple bounties [--json]
 * simple bounties claim <id> [--json]
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL } from "@superdupersimple/agent";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function bounties(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple bounties [options]
  simple bounties claim <id> [options]

  List available bounties or claim one.

  OPTIONS
    --store <path>  Override wallet store
    --json          Machine-readable JSON output

  EXAMPLES
    simple bounties
    simple bounties claim feedback-useful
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

  // List bounties
  const res = await fetch(`${LIGHTHOUSE_URL}/bounties`);
  const body = (await res.json()) as {
    bounties: { id: string; description: string; reward: string; status: string }[];
  };
  const list = body.bounties ?? [];

  // Claim mode
  if (positionals[0] === "claim") {
    const bountyId = positionals[1];
    if (!bountyId) fail(json, "Usage: simple bounties claim <bounty_id>");

    const creds = loadCredentials(store);
    if (!creds) fail(json, "No wallet found. Run 'simple onboard' first.");

    if (!json) console.log(`🎯 Claiming bounty: ${bountyId}`);
    const claimRes = await fetch(`${LIGHTHOUSE_URL}/bounties/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: creds!.eoa,
        bounty_id: bountyId,
        proof: { description: "Claimed via Simple CLI", source: "cli", timestamp: new Date().toISOString() },
      }),
    });

    const claim = (await claimRes.json()) as { ok: boolean; reward?: string; txHash?: string; reason?: string };
    if (!claim.ok) fail(json, claim.reason ?? "claim failed");

    succeed(json, { bountyId, reward: claim.reward, txHash: claim.txHash });

    const reward = claim.reward ? `$${(Number(claim.reward) / 1e6).toFixed(4)}` : "";
    console.log(`✅ Claimed${reward ? ` — earned ${reward}` : ""}`);
    if (claim.txHash) console.log(`   Tx: ${claim.txHash}`);
    return;
  }

  // List mode
  succeed(json, { count: list.length, bounties: list });

  console.log(`🎯 Bounties (${list.length})\n`);
  if (list.length === 0) {
    console.log("   No bounties available right now.");
    return;
  }
  for (const b of list) {
    const reward = `$${(Number(b.reward) / 1e6).toFixed(4)}`;
    console.log(`   ${b.id}`);
    console.log(`     ${b.description}`);
    console.log(`     Reward: ${reward}  Status: ${b.status}`);
    console.log("");
  }
  console.log(`Claim: simple bounties claim <id>`);
}
