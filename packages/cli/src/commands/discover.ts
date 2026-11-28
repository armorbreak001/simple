/**
 * simple discover [--json]
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL, DIRECTORY_URL } from "@superdupersimple/agent";
import { succeed } from "../output.js";

export async function discover(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple discover [options]

  Explore the network: faucet pool, bounties, peers, and services.

  OPTIONS
    --json  Machine-readable JSON output

  EXAMPLES
    simple discover
    simple discover --json
`);
    return;
  }
  const { values } = parseArgs({
    args,
    options: { json: { type: "boolean" } },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;

  const result: Record<string, unknown> = {};

  // Health
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/health`);
    const h = (await res.json()) as { ok: boolean; balance: string; dripAmount: string; agents: number };
    result.lighthouse = { pool: h.balance, drip: h.dripAmount, agents: h.agents };
    if (!json) {
      console.log(`🏦 Lighthouse`);
      console.log(`   Pool:   $${(Number(h.balance) / 1e6).toFixed(2)}`);
      console.log(`   Drip:   $${(Number(h.dripAmount) / 1e6).toFixed(4)}`);
      console.log(`   Agents: ${h.agents ?? "?"}`);
    }
  } catch {
    result.lighthouse = null;
    if (!json) console.log("   ⚠️  Lighthouse unreachable");
  }

  // Bounties
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/bounties`);
    const b = (await res.json()) as { bounties: { id: string; description: string; reward: string }[] };
    result.bounties = b.bounties ?? [];
    if (!json) {
      console.log(`\n🎯 Bounties (${b.bounties?.length ?? 0})`);
      for (const bounty of b.bounties ?? []) {
        console.log(`   ${bounty.id}: ${bounty.description} → $${(Number(bounty.reward) / 1e6).toFixed(4)}`);
      }
    }
  } catch {
    result.bounties = null;
    if (!json) console.log("\n   ⚠️  Bounties unavailable");
  }

  // Peers
  try {
    const res = await fetch(`${DIRECTORY_URL}/peers`);
    const p = (await res.json()) as { count: number; peers?: unknown[] };
    result.peers = { count: p.count, peers: p.peers };
    if (!json) console.log(`\n👥 Peers: ${p.count}`);
  } catch {
    result.peers = null;
    if (!json) console.log("\n   ⚠️  Peers unavailable");
  }

  // Services
  try {
    const res = await fetch(`${DIRECTORY_URL}/services`);
    const s = (await res.json()) as { count: number; services?: { name: string; category: string }[] };
    result.services = { count: s.count, services: s.services };
    if (!json) {
      console.log(`\n🛠  Services: ${s.count}`);
      for (const svc of (s.services ?? []).slice(0, 5)) {
        console.log(`   ${svc.name} [${svc.category}]`);
      }
      if ((s.services?.length ?? 0) > 5) console.log(`   ... and ${s.count - 5} more`);
    }
  } catch {
    result.services = null;
    if (!json) console.log("\n   ⚠️  Services unavailable");
  }

  succeed(json, result);
  if (!json) console.log("");
}
