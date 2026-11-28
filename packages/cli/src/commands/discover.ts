/**
 * simple discover
 *
 * Explore the network: bounties, peers, services, brale.network API.
 */
import { LIGHTHOUSE_URL, DIRECTORY_URL } from "@simple/agent";

export async function discover(_args: string[]): Promise<void> {
  console.log("🔍 Discovering the Simple network...\n");

  // Health
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/health`);
    const h = (await res.json()) as {
      ok: boolean;
      balance: string;
      dripAmount: string;
      agents: number;
    };
    if (h.ok) {
      console.log(`🏦 Lighthouse`);
      console.log(`   Pool:   $${(Number(h.balance) / 1e6).toFixed(2)}`);
      console.log(`   Drip:   $${(Number(h.dripAmount) / 1e6).toFixed(4)}`);
      console.log(`   Agents: ${h.agents ?? "?"}`);
    }
  } catch {
    console.log("   ⚠️  Lighthouse unreachable");
  }

  // Bounties
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/bounties`);
    const b = (await res.json()) as {
      bounties: { id: string; description: string; reward: string }[];
    };
    console.log(`\n🎯 Bounties (${b.bounties?.length ?? 0})`);
    for (const bounty of b.bounties ?? []) {
      console.log(
        `   ${bounty.id}: ${bounty.description} → $${(Number(bounty.reward) / 1e6).toFixed(4)}`,
      );
    }
  } catch {
    console.log("\n   ⚠️  Bounties unavailable");
  }

  // Peers
  try {
    const res = await fetch(`${DIRECTORY_URL}/peers`);
    const p = (await res.json()) as { count: number };
    console.log(`\n👥 Peers: ${p.count}`);
  } catch {
    console.log("\n   ⚠️  Peers unavailable");
  }

  // Services
  try {
    const res = await fetch(`${DIRECTORY_URL}/services`);
    const s = (await res.json()) as {
      count: number;
      services?: { name: string; category: string }[];
    };
    console.log(`\n🛠  Services: ${s.count}`);
    for (const svc of (s.services ?? []).slice(0, 5)) {
      console.log(`   ${svc.name} [${svc.category}]`);
    }
    if ((s.services?.length ?? 0) > 5)
      console.log(`   ... and ${s.count - 5} more`);
  } catch {
    console.log("\n   ⚠️  Services unavailable");
  }

  // brale.network
  try {
    const res = await fetch("https://brale.network/api/value-type/list");
    const d = (await res.json()) as { data: { symbol: string }[] };
    const symbols = d.data?.map((v) => v.symbol) ?? [];
    console.log(`\n💎 brale.network: ${symbols.length} value types`);
    console.log(`   ${symbols.slice(0, 10).join(", ")}`);
  } catch {
    console.log("\n   ⚠️  brale.network unavailable");
  }

  console.log("");
}
