// Fund a slice of agents from parent wallet. Usage:
// npx tsx tests/swarm/fund-batch.ts <agents-file> <start> <count> <parent-store>
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";

async function main() {
  const agentsFile = process.argv[2] ?? "/tmp/swarm-agents.json";
  const start = parseInt(process.argv[3] ?? "0", 10);
  const count = parseInt(process.argv[4] ?? "10", 10);
  const parentStore = process.argv[5] ?? "/tmp/simple-swarm-parent";

  const allAgents = JSON.parse(readFileSync(agentsFile, "utf8"));
  const batch = allAgents.slice(start, start + count);
  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const parentAccount = privateKeyToAccount(parent.privateKey as `0x${string}`);

  console.log(`Funding agents ${start}-${start + batch.length - 1} from ${parentAccount.address}`);

  // Prepare batch
  const prepRes = await fetch(`${LIGHTHOUSE}/send/batch/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: parent.eoa,
      recipients: batch.map((a: any) => ({ to: a.eoa, amount: "0.001" })),
    }),
  });
  const prep = (await prepRes.json()) as any;
  if (!prep.ok) {
    console.error(`FAIL prepare: ${prep.reason} ${prep.error?.slice(0, 200) ?? ""}`);
    process.exit(1);
  }

  // Sign
  const sig = await parentAccount.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });

  // Execute
  const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
  });
  const exec = (await execRes.json()) as any;
  if (exec.ok) {
    console.log(`OK: ${batch.length} agents funded (${start}-${start + batch.length - 1}) tx:${exec.txHash?.slice(0, 16)}...`);
  } else {
    console.error(`FAIL execute: ${exec.reason}`);
    process.exit(1);
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
