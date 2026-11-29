// Disciplined blast runner: one blast at a time, monitored, always sweeps.
// Usage: npx tsx tests/swarm/runner.ts <total-target> <agents-per-blast> <rounds-per-blast>
import { execSync } from "child_process";
import { readFileSync, appendFileSync, existsSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const parentStore = "/tmp/simple-swarm-parent";
const summaryFile = "/tmp/swarm-runner-summary.txt";

function log(msg: string) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  console.log(line);
  appendFileSync(summaryFile, line + "\n");
}

async function getBalances(): Promise<{ parent: string; pool: string }> {
  try {
    const [pRes, hRes] = await Promise.all([
      fetch(`${LIGHTHOUSE}/balance/0x25A64853102e0E3f8637033739A2b3e2252b8Dd2`).then(r => r.json()) as any,
      fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as any,
    ]);
    return { parent: pRes.displayTotal ?? "?", pool: hRes.balanceUsd ?? "?" };
  } catch {
    return { parent: "?", pool: "?" };
  }
}

async function countTxs(): Promise<number> {
  try {
    const out = execSync('cat /tmp/swarm-txhashes-*.txt 2>/dev/null | grep -c "^TX\\|^FUND\\|^SWEEP"', { encoding: "utf8" });
    return parseInt(out.trim()) || 0;
  } catch { return 0; }
}

async function main() {
  const totalTarget = parseInt(process.argv[2] ?? "5000", 10);
  const agentsPerBlast = parseInt(process.argv[3] ?? "10", 10);
  const roundsPerBlast = parseInt(process.argv[4] ?? "100", 10);

  const startTxs = await countTxs();
  const startBal = await getBalances();

  log(`🏁 RUNNER START: target ${totalTarget} new txs`);
  log(`   Config: ${agentsPerBlast} agents × ${roundsPerBlast} rounds per blast`);
  log(`   Starting balances: parent=${startBal.parent}, pool=${startBal.pool}`);
  log(`   Txs already banked: ${startTxs}`);

  let blastNum = 100; // start high to avoid collisions with old blast files
  let totalNew = 0;

  while (totalNew < totalTarget) {
    blastNum++;
    const blastId = `r${blastNum}`;
    const txFile = `/tmp/swarm-txhashes-${blastId}.txt`;
    const beforeTxs = await countTxs();

    log(`\n── Blast ${blastId}: ${agentsPerBlast}×${roundsPerBlast} ──`);

    // Reset parent nonce before each blast to prevent KV drift
    try {
      await fetch(`${LIGHTHOUSE}/nonce/reset/${JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8")).eoa}`, { method: "POST" });
    } catch {}

    // Run the megablast synchronously
    try {
      execSync(
        `cd /Users/bpmilne/sc && npx tsx tests/swarm/megablast.ts ${agentsPerBlast} ${roundsPerBlast} ${parentStore} ${blastId}`,
        { stdio: "inherit", timeout: 15 * 60 * 1000 } // 15 min timeout
      );
    } catch (e: any) {
      log(`  ⚠️ Blast ${blastId} exited with error: ${e.message?.slice(0, 100)}`);
    }

    // Count results
    let blastTxs = 0;
    if (existsSync(txFile)) {
      try {
        const content = readFileSync(txFile, "utf8");
        blastTxs = (content.match(/^(TX|FUND|SWEEP)/gm) || []).length;
        const sweeps = (content.match(/^SWEEP/gm) || []).length;
        const funds = (content.match(/^FUND/gm) || []).length;
        const p2p = (content.match(/^TX/gm) || []).length;
        log(`  Result: ${blastTxs} txs (${funds} fund, ${p2p} p2p, ${sweeps} sweep)`);
        if (sweeps === 0 && funds > 0) {
          log(`  ⚠️ WARNING: Funded but no sweeps — agents may have stranded funds!`);
        }
      } catch {}
    } else {
      log(`  Result: 0 txs (no output file)`);
    }

    totalNew += blastTxs;
    const bal = await getBalances();
    const totalAll = await countTxs();
    log(`  Running total: ${totalNew} new + ${startTxs} prior = ${totalAll} total`);
    log(`  Balances: parent=${bal.parent}, pool=${bal.pool}`);

    // If blast produced 0 txs, wait before retrying (maybe nonce issue)
    if (blastTxs === 0) {
      log(`  💤 Zero txs — waiting 10s for nonces to clear before retry`);
      await new Promise(r => setTimeout(r, 10000));
    }

    // Progress report every 5 blasts
    if (blastNum % 5 === 0) {
      const pct = ((totalNew / totalTarget) * 100).toFixed(1);
      log(`\n📊 PROGRESS: ${totalNew}/${totalTarget} (${pct}%) | Total all-time: ${totalAll}`);
    }
  }

  const endBal = await getBalances();
  const endTxs = await countTxs();
  log(`\n${"=".repeat(60)}`);
  log(`✅ RUNNER COMPLETE`);
  log(`   New txs this run: ${totalNew}`);
  log(`   Total all-time: ${endTxs}`);
  log(`   Balances: parent=${endBal.parent}, pool=${endBal.pool}`);
  log(`   Cost: parent went from ${startBal.parent} to ${endBal.parent}`);
  log(`${"=".repeat(60)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
