// Agents do real on-chain transactions. Usage:
// npx tsx tests/swarm/transact.ts <agents-file> <start> <count> <rounds>
// Each round: every agent sends $0.0001 to a random peer. All gasless.
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";

async function main() {
  const agentsFile = process.argv[2] ?? "/tmp/swarm-agents.json";
  const start = parseInt(process.argv[3] ?? "0", 10);
  const count = parseInt(process.argv[4] ?? "50", 10);
  const rounds = parseInt(process.argv[5] ?? "1", 10);
  const allAgents = JSON.parse(readFileSync(agentsFile, "utf8"));
  const agents = allAgents.slice(start, start + count);

  console.log(`${agents.length} agents × ${rounds} rounds = ${agents.length * rounds} transactions`);
  let success = 0, failed = 0, skipped = 0;
  const t0 = Date.now();
  const WAVE = 5; // 5 concurrent sends to avoid relay overload

  for (let round = 0; round < rounds; round++) {
    for (let w = 0; w < agents.length; w += WAVE) {
      const wave = agents.slice(w, w + WAVE);
      await Promise.all(wave.map(async (agent: any) => {
        try {
          // Pick a random peer (not self)
          let peer;
          do { peer = agents[Math.floor(Math.random() * agents.length)]; } while (peer.eoa === agent.eoa);

          const account = privateKeyToAccount(agent.privateKey as `0x${string}`);

          // Prepare
          const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: agent.eoa, to: peer.eoa, amount: "0.0001" }),
          });
          const prep = (await prepRes.json()) as any;
          if (!prep.ok) {
            if (prep.reason === "insufficient_balance") skipped++;
            else failed++;
            return;
          }

          // Sign
          const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });

          // Execute
          const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
          });
          const exec = (await execRes.json()) as any;
          if (exec.ok) success++;
          else failed++;
        } catch { failed++; }
      }));
    }
    const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(`  Round ${round + 1}/${rounds}: ${success} sent, ${failed} failed, ${skipped} skipped (${elapsed}s)`);
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\nDone: ${success} transactions, ${failed} failed, ${skipped} insufficient_balance in ${elapsed}s`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
