// Register all funded agents so their SA is known. Usage:
// npx tsx tests/swarm/register-batch.ts <agents-file>
import { readFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const BATCH = 50;

async function main() {
  const agentsFile = process.argv[2] ?? "/tmp/swarm-agents.json";
  const agents = JSON.parse(readFileSync(agentsFile, "utf8"));
  console.log(`Registering ${agents.length} agents...`);
  let registered = 0, skipped = 0, failed = 0;
  const t0 = Date.now();

  for (let i = 0; i < agents.length; i += BATCH) {
    const wave = agents.slice(i, i + BATCH);
    await Promise.all(wave.map(async (agent: any) => {
      try {
        const res = await fetch(`${LIGHTHOUSE}/agent/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: agent.eoa }),
        });
        const data = (await res.json()) as any;
        if (data.ok) registered++;
        else if (data.reason === "no_balance") skipped++;
        else skipped++;
      } catch { failed++; }
    }));
    if ((i / BATCH) % 10 === 0) {
      console.log(`  ${i + wave.length}/${agents.length}: ${registered} registered, ${skipped} skipped, ${failed} failed`);
    }
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\nDone: ${registered} registered, ${skipped} skipped, ${failed} failed in ${elapsed}s`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
