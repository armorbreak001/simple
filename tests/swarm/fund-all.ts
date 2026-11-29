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

  // Pre-register all agents so batch-fund routes to their SAs (#17 follow-up)
  // Without this, /send/batch/prepare sends to EOAs (agents aren't "known Simple users")
  console.log("Pre-registering agents (marks funded: key in KV)...");
  const REG_WAVE = 50;
  let regCount = 0;
  for (let r = 0; r < total; r += REG_WAVE) {
    const wave = agents.slice(r, r + REG_WAVE);
    await Promise.all(wave.map(async (a: any) => {
      try {
        await fetch(`${LIGHTHOUSE}/agent/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: a.eoa }),
        });
        regCount++;
      } catch { /* best-effort */ }
    }));
  }
  console.log(`  Registered ${regCount}/${total}`);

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
      // Retry once after 2s cooldown (#16 — CF throttling under sustained load)
      console.log(`  ${batchNum}/${batches}: ERROR - retrying in 2s...`);
      await new Promise(r => setTimeout(r, 2000));
      try {
        const prepRes2 = await fetch(`${LIGHTHOUSE}/send/batch/prepare`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            from: parent.eoa,
            recipients: batch.map((a: any) => ({ to: a.eoa, amount: "0.001" })),
          }),
        });
        const prep2 = (await prepRes2.json()) as any;
        if (prep2.ok && prep2.userOpHash) {
          const sig2 = await parentAccount.signMessage({ message: { raw: prep2.userOpHash as `0x${string}` } });
          const execRes2 = await fetch(`${LIGHTHOUSE}/send/execute`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prep2.sessionId, signature: sig2 }),
          });
          const exec2 = (await execRes2.json()) as any;
          if (exec2.ok) { for (const a of batch) a.funded = true; funded += batch.length; console.log(`  ${batchNum}/${batches}: ✅ retry OK`); continue; }
        }
        failed += batch.length;
      } catch { failed += batch.length; }
    }
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\nDone: ${funded} funded, ${failed} failed in ${elapsed}s`);
  
  // Check parent balance after
  const bal = await fetch(`${LIGHTHOUSE}/balance/${parent.eoa}`).then(r => r.json()) as any;
  console.log(`Parent balance: ${bal.displayTotal}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
