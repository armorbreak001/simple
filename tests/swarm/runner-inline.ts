// Single-process blast runner — no subprocesses, no OOM.
// Runs megablast logic inline, one blast at a time.
// Usage: npx tsx tests/swarm/runner-inline.ts <total-target> <agents-per-blast> <rounds-per-blast>
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const LIGHTHOUSE_EOA = "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb";
const FUND_BATCH = 10;
const WAVE = 20;
const parentStore = "/tmp/simple-swarm-parent";
const summaryFile = "/tmp/swarm-runner-summary.txt";

interface Agent { index: number; eoa: string; sa: string; privateKey: `0x${string}`; }

function log(msg: string) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  console.log(line);
  appendFileSync(summaryFile, line + "\n");
}

async function getBalances(): Promise<{ parent: string; pool: string }> {
  const [pRes, hRes] = await Promise.all([
    fetch(`${LIGHTHOUSE}/balance/0x25A64853102e0E3f8637033739A2b3e2252b8Dd2`).then(r => r.json()) as any,
    fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as any,
  ]);
  return { parent: pRes.displayTotal ?? "?", pool: hRes.balanceUsd ?? "?" };
}

async function countTxs(): Promise<number> {
  try {
    let total = 0;
    for (let i = 101; i < 10000; i++) {
      const f = `/tmp/swarm-txhashes-r${i}.txt`;
      if (!existsSync(f)) continue;
      const content = readFileSync(f, "utf8");
      total += (content.match(/^(TX|FUND|SWEEP)/gm) || []).length;
    }
    return total;
  } catch { return 0; }
}

async function runBlast(
  parent: { eoa: string; privateKey: `0x${string}` },
  count: number,
  rounds: number,
  blastId: string,
): Promise<{ txs: number; funds: number; p2p: number; sweeps: number }> {
  const parentAccount = privateKeyToAccount(parent.privateKey);
  const txLog = `/tmp/swarm-txhashes-${blastId}.txt`;
  writeFileSync(txLog, `# BLAST ${count}×${rounds} — ${new Date().toISOString()}\n`);

  // Phase 1: Generate wallets
  const agents: Agent[] = Array.from({ length: count }, (_, i) => {
    const pk = generatePrivateKey();
    return { index: i, eoa: privateKeyToAccount(pk).address, sa: "", privateKey: pk };
  });
  log(`  Generated ${count} wallets`);

  // Phase 2: Derive SAs
  for (let i = 0; i < count; i += 50) {
    const wave = agents.slice(i, i + 50);
    await Promise.all(wave.map(async (a) => {
      try {
        const r = await fetch(`${LIGHTHOUSE}/balance/${a.eoa}`);
        const d = (await r.json()) as any;
        if (d.sa) a.sa = d.sa;
      } catch {}
    }));
  }
  const withSA = agents.filter(a => a.sa);
  log(`  Derived ${withSA.length}/${count} SAs`);

  // Phase 3: Fund SEQUENTIALLY
  const fundAmt = Math.max(0.002, rounds * 0.0001 * 2).toFixed(4);
  let funded = 0;
  for (let i = 0; i < withSA.length; i += FUND_BATCH) {
    const batch = withSA.slice(i, i + FUND_BATCH);
    const bn = Math.floor(i / FUND_BATCH) + 1;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const prepRes = await fetch(`${LIGHTHOUSE}/send/batch/prepare`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: parent.eoa, recipients: batch.map(a => ({ to: a.sa, amount: fundAmt })) }),
        });
        const prep = (await prepRes.json()) as any;
        if (!prep.ok) {
          if (prep.reason === "insufficient_balance") { log(`  OUT OF FUNDS at batch ${bn}`); i = withSA.length; break; }
          log(`  Fund batch ${bn} attempt ${attempt + 1}: ${prep.reason}`);
          if (prep.reason === "nonce_conflict" || prep.reason === "paymaster_rate_limited") {
            await fetch(`${LIGHTHOUSE}/nonce/reset/${parent.eoa}`, { method: "POST" });
          }
          await new Promise(r => setTimeout(r, 3000));
          continue;
        }
        const sig = await parentAccount.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });
        const exec = (await execRes.json()) as any;
        if (exec.ok) {
          funded += batch.length;
          appendFileSync(txLog, `FUND batch${bn}: ${exec.txHash}\n`);
          await Promise.all(batch.map(async (a) => {
            try { await fetch(`${LIGHTHOUSE}/agent/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: a.eoa }) }); } catch {}
          }));
          break;
        }
        log(`  Fund batch ${bn} exec fail: ${exec.reason}`);
        if (exec.reason === "nonce_conflict") {
          await fetch(`${LIGHTHOUSE}/nonce/reset/${parent.eoa}`, { method: "POST" });
        }
        await new Promise(r => setTimeout(r, 3000));
      } catch (e: any) {
        log(`  Fund batch ${bn} error: ${e.message?.slice(0, 80)}`);
        await new Promise(r => setTimeout(r, 3000));
      }
    }
  }
  log(`  Funded ${funded} agents ($${(funded * parseFloat(fundAmt)).toFixed(3)}) in total`);

  // Phase 4: P2P rounds
  const fundedAgents = withSA.slice(0, funded);
  let txOk = 0, txFail = 0;
  const amount = "0.0001";

  for (let round = 1; round <= rounds; round++) {
    let rOk = 0, rFail = 0;
    for (let w = 0; w < fundedAgents.length; w += WAVE) {
      const wave = fundedAgents.slice(w, w + WAVE);
      await Promise.all(wave.map(async (agent) => {
        try {
          let peer;
          do { peer = fundedAgents[Math.floor(Math.random() * fundedAgents.length)]; } while (peer.eoa === agent.eoa && fundedAgents.length > 1);
          const account = privateKeyToAccount(agent.privateKey);
          const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: agent.eoa, to: peer.sa, amount }),
          });
          const prep = (await prepRes.json()) as any;
          if (!prep.ok) { rFail++; return; }
          const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
          const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
          });
          const exec = (await execRes.json()) as any;
          if (exec.ok) {
            rOk++;
            appendFileSync(txLog, `TX r${round} ${agent.eoa.slice(0,10)}→${peer.eoa.slice(0,10)}: ${exec.txHash}\n`);
          } else rFail++;
        } catch { rFail++; }
      }));
    }
    txOk += rOk; txFail += rFail;
    if (round % 10 === 0 || round === rounds) {
      log(`  Round ${round}/${rounds}: ${txOk}✅ ${txFail}❌`);
    }
  }

  // Phase 5: Sweep
  let swept = 0;
  for (let w = 0; w < fundedAgents.length; w += WAVE) {
    const wave = fundedAgents.slice(w, w + WAVE);
    await Promise.all(wave.map(async (agent) => {
      try {
        const balRes = await fetch(`${LIGHTHOUSE}/balance/${agent.eoa}`);
        const bal = (await balRes.json()) as any;
        const saBalance = BigInt(bal?.balances?.sa ?? "0");
        if (saBalance <= 100n) return;
        const account = privateKeyToAccount(agent.privateKey);
        const amt = (Number(saBalance) / 1e6).toFixed(6);
        const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: agent.eoa, to: LIGHTHOUSE_EOA, amount: amt }),
        });
        const prep = (await prepRes.json()) as any;
        if (!prep.ok) return;
        const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });
        const exec = (await execRes.json()) as any;
        if (exec.ok) { swept++; appendFileSync(txLog, `SWEEP ${agent.eoa.slice(0,10)}→lighthouse: ${exec.txHash}\n`); }
      } catch {}
    }));
  }
  log(`  Swept ${swept}/${funded} agents`);

  // Count results
  const content = existsSync(txLog) ? readFileSync(txLog, "utf8") : "";
  const funds = (content.match(/^FUND/gm) || []).length;
  const p2p = (content.match(/^TX/gm) || []).length;
  const sweeps = (content.match(/^SWEEP/gm) || []).length;

  return { txs: funds + p2p + sweeps, funds, p2p, sweeps };
}

async function main() {
  const totalTarget = parseInt(process.argv[2] ?? "5000", 10);
  const agentsPerBlast = parseInt(process.argv[3] ?? "10", 10);
  const roundsPerBlast = parseInt(process.argv[4] ?? "100", 10);

  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const startTxs = await countTxs();
  const startBal = await getBalances();

  writeFileSync(summaryFile, ""); // clear
  log(`🏁 RUNNER START: target ${totalTarget} new txs`);
  log(`   Config: ${agentsPerBlast} agents × ${roundsPerBlast} rounds per blast`);
  log(`   Starting balances: parent=${startBal.parent}, pool=${startBal.pool}`);
  log(`   Txs already banked: ${startTxs}`);

  let blastNum = 100;
  let totalNew = 0;
  let consecutiveZero = 0;

  while (totalNew < totalTarget) {
    blastNum++;
    const blastId = `r${blastNum}`;

    log(`\n── Blast ${blastId}: ${agentsPerBlast}×${roundsPerBlast} ──`);

    // Reset nonce before each blast
    await fetch(`${LIGHTHOUSE}/nonce/reset/${parent.eoa}`, { method: "POST" });

    try {
      const result = await runBlast(parent, agentsPerBlast, roundsPerBlast, blastId);
      totalNew += result.txs;

      const bal = await getBalances();
      const totalAll = startTxs + totalNew;
      log(`  Result: ${result.txs} txs (${result.funds} fund, ${result.p2p} p2p, ${result.sweeps} sweep)`);
      log(`  Running total: ${totalNew} new + ${startTxs} prior = ${totalAll} total`);
      log(`  Balances: parent=${bal.parent}, pool=${bal.pool}`);

      if (result.txs === 0) {
        consecutiveZero++;
        if (consecutiveZero >= 5) {
          log(`  ❌ 5 consecutive zero-tx blasts — aborting`);
          break;
        }
        log(`  💤 Zero txs — waiting 15s before retry (${consecutiveZero}/5)`);
        await new Promise(r => setTimeout(r, 15000));
      } else {
        consecutiveZero = 0;
      }

      if (result.funds > 0 && result.sweeps === 0) {
        log(`  ⚠️ WARNING: Funded but no sweeps — agents may have stranded funds!`);
      }
    } catch (e: any) {
      log(`  ❌ Blast ${blastId} crashed: ${e.message?.slice(0, 100)}`);
      consecutiveZero++;
      if (consecutiveZero >= 5) break;
      await new Promise(r => setTimeout(r, 10000));
    }

    // Progress report every 5 blasts
    if (blastNum % 5 === 0) {
      const pct = ((totalNew / totalTarget) * 100).toFixed(1);
      const totalAll = startTxs + totalNew;
      log(`\n📊 PROGRESS: ${totalNew}/${totalTarget} (${pct}%) | Total all-time: ${totalAll}`);
    }

    // Force GC hint
    if (global.gc) global.gc();
  }

  const endBal = await getBalances();
  const endTxs = startTxs + totalNew;
  log(`\n${"=".repeat(60)}`);
  log(`✅ RUNNER COMPLETE`);
  log(`   New txs this run: ${totalNew}`);
  log(`   Total all-time: ${endTxs}`);
  log(`   Balances: parent=${endBal.parent}, pool=${endBal.pool}`);
  log(`   Cost: parent went from ${startBal.parent} to ${endBal.parent}`);
  log(`${"=".repeat(60)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
