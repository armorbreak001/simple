// Sweep all funded agents' balances back to lighthouse. Usage:
// npx tsx tests/swarm/sweep.ts <agents-file> <parent-store>
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const LIGHTHOUSE_EOA = "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb";
const BATCH = 10;

async function main() {
  const agentsFile = process.argv[2] ?? "/tmp/swarm-agents.json";
  const agents = JSON.parse(readFileSync(agentsFile, "utf8"));
  console.log(`Sweeping ${agents.length} agents back to @lighthouse`);

  let swept = 0, skipped = 0, failed = 0;
  const t0 = Date.now();

  // Process in waves to avoid overwhelming the API
  for (let i = 0; i < agents.length; i += BATCH) {
    const wave = agents.slice(i, i + BATCH);
    await Promise.all(wave.map(async (agent: any) => {
      try {
        // Check balance first
        const balRes = await fetch(`${LIGHTHOUSE}/balance/${agent.eoa}`);
        const bal = (await balRes.json()) as any;
        const saBalance = BigInt(bal?.balances?.sa ?? "0");
        if (saBalance <= 0n) { skipped++; return; }

        // Prepare send back to lighthouse
        const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: agent.eoa, to: LIGHTHOUSE_EOA, amount: (Number(saBalance) / 1e6).toFixed(6) }),
        });
        const prep = (await prepRes.json()) as any;
        if (!prep.ok) { skipped++; return; }

        // Sign and execute
        const account = privateKeyToAccount(agent.privateKey as `0x${string}`);
        const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });
        const exec = (await execRes.json()) as any;
        if (exec.ok) swept++;
        else failed++;
      } catch { failed++; }
    }));

    if ((i / BATCH) % 20 === 0) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`  ${i + wave.length}/${agents.length}: ${swept} swept, ${skipped} empty, ${failed} failed (${elapsed}s)`);
    }
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\nDone: ${swept} swept, ${skipped} empty/skipped, ${failed} failed in ${elapsed}s`);

  // Check pool after
  const health = await fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as any;
  console.log(`Pool: ${health.balanceUsd} (${health.dripsRemaining} drips)`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
