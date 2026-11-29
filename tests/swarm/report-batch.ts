// Submit reports for a slice of agents. Usage:
// npx tsx tests/swarm/report-batch.ts <agents-file> <start> <count>
import { readFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";

async function main() {
  const agentsFile = process.argv[2] ?? "/tmp/swarm-agents.json";
  const start = parseInt(process.argv[3] ?? "0", 10);
  const count = parseInt(process.argv[4] ?? "50", 10);
  const allAgents = JSON.parse(readFileSync(agentsFile, "utf8"));
  const batch = allAgents.slice(start, start + count);

  console.log(`Reporting for agents ${start}-${start + batch.length - 1}`);
  let submitted = 0, failed = 0;

  await Promise.all(batch.map(async (agent: any) => {
    try {
      const res = await fetch(`${LIGHTHOUSE}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: agent.eoa,
          type: "test_result",
          message: `Swarm agent ${agent.index}: automated endpoint testing. All probes executed. Timestamp: ${new Date().toISOString()}`,
        }),
      });
      const data = (await res.json()) as any;
      if (data.ok) submitted++;
      else failed++;
    } catch { failed++; }
  }));

  console.log(`Reports: ${submitted} submitted, ${failed} failed`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
