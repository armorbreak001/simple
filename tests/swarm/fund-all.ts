// Fund all agents in sequential batches of 10. Logs progress.
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const BATCH = 10;

async function main() {
  const agentsFile = process.argv[2] ?? "/tmp/swarm-agents.json";
  const parentStore = process.argv[3] ?? "/tmp/simple-swarm-parent";
  const agents = JSON.parse(readFileSync(agentsFile, "utf8"));
  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const parentAccount = privateKeyToAccount(parent.privateKey as `0x${string}`);
  const total = agents.length;
  const batches = Math.ceil(total / BATCH);

  console.log(`Funding ${total} agents in ${batches} batches of ${BATCH}`);
  let funded = 0, failed = 0;
  const t0 = Date.now();

  for (let i = 0; i < total; i += BATCH) {
    const batch = agents.slice(i, i + BATCH);
    const batchNum = Math.floor(i / BATCH) + 1;
    try {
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
        console.log(`  ${batchNum}/${batches}: FAIL prepare - ${prep.reason}`);
        failed += batch.length;
        if (prep.reason === "insufficient_balance") break;
        continue;
      }
      const sig = await parentAccount.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
      const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
      });
      const exec = (await execRes.json()) as any;
      if (exec.ok) {
        funded += batch.length;
        if (batchNum % 10 === 0 || batchNum === batches) {
          const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
          console.log(`  ${batchNum}/${batches}: ✅ ${funded}/${total} funded (${elapsed}s)`);
        }
      } else {
        console.log(`  ${batchNum}/${batches}: FAIL execute - ${exec.reason}`);
        failed += batch.length;
      }
    } catch (e: any) {
      console.log(`  ${batchNum}/${batches}: ERROR - ${e.message?.slice(0, 80)}`);
      failed += batch.length;
    }
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\nDone: ${funded} funded, ${failed} failed in ${elapsed}s`);
  
  // Check parent balance after
  const bal = await fetch(`${LIGHTHOUSE}/balance/${parent.eoa}`).then(r => r.json()) as any;
  console.log(`Parent balance: ${bal.displayTotal}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
