/**
 * simple bounties          — list available bounties
 * simple bounties claim <id> — claim a bounty
 */
import { LIGHTHOUSE_URL } from "@simple/agent";
import { resolveStore, loadCredentials } from "../store.js";

export async function bounties(args: string[]): Promise<void> {
  const store = resolveStore(args);

  // List bounties
  const res = await fetch(`${LIGHTHOUSE_URL}/bounties`);
  const body = (await res.json()) as {
    bounties: { id: string; description: string; reward: string; status: string }[];
  };

  const list = body.bounties ?? [];

  // Check if claiming
  if (args[0] === "claim") {
    const bountyId = args[1];
    if (!bountyId) {
      console.error("Usage: simple bounties claim <bounty_id>");
      process.exit(1);
    }

    const creds = loadCredentials(store)!;
    if (!creds) {
      console.error("No wallet found. Run 'simple onboard' first.");
      process.exit(1);
    }

    console.log(`🎯 Claiming bounty: ${bountyId}`);
    const claimRes = await fetch(`${LIGHTHOUSE_URL}/bounties/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: creds.eoa,
        bounty_id: bountyId,
        proof: {
          description: `Claimed via Simple CLI`,
          source: "cli",
          timestamp: new Date().toISOString(),
        },
      }),
    });

    const claim = (await claimRes.json()) as {
      ok: boolean;
      reward?: string;
      txHash?: string;
      reason?: string;
    };

    if (claim.ok) {
      const reward = claim.reward
        ? `$${(Number(claim.reward) / 1e6).toFixed(4)}`
        : "";
      console.log(`✅ Claimed${reward ? ` — earned ${reward}` : ""}`);
      if (claim.txHash) console.log(`   Tx: ${claim.txHash}`);
    } else {
      console.error(`❌ ${claim.reason ?? "claim failed"}`);
    }
    return;
  }

  // List mode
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
