// Recycling blast — funds agents in cohorts, sweeps back, reuses funds.
// 10,000 agents on $0.50 by recycling through 20 cohorts of 500.
// Agent keys are derived from a single HD seed per cohort.
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { createMnemonic, deriveKeys } from "../../packages/core/src/vault.js";

let sigTermCount = 0;
process.on("SIGTERM", () => { sigTermCount++; });
process.on("uncaughtException", (e) => {
  appendFileSync("/tmp/blast-recycle.log", `\nUNCAUGHT: ${e.stack}\n`);
  process.exit(1);
});
process.on("unhandledRejection", (e: any) => {
  appendFileSync("/tmp/blast-recycle.log", `\nUNHANDLED: ${e?.stack ?? e}\n`);
  process.exit(1);
});

const LIGHTHOUSE = "https://api.superdupersimple.com";
const FUND_BATCH = 10;
const TX_WAVE = parseInt(process.env.TX_WAVE ?? "50", 10);
const FUND_AMOUNT = process.env.FUND_AMOUNT ?? "0.001";
const COHORT_SIZE = parseInt(process.env.COHORT_SIZE ?? "500", 10);
const ROUNDS_PER_COHORT = parseInt(process.env.ROUNDS ?? "1", 10);

interface Agent { index: number; eoa: string; privateKey: `0x${string}`; balance: number; }

function log(msg: string) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  console.log(line);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function safeFetch(url: string, opts?: RequestInit, retries = 3): Promise<any> {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, opts);
      const text = await res.text();
      try { return JSON.parse(text); } catch {
        if (i < retries - 1) { await sleep(2000 * (i + 1)); continue; }
        return { ok: false, reason: "html_error", raw: text.slice(0, 200) };
      }
    } catch (e: any) {
      if (i < retries - 1) { await sleep(2000 * (i + 1)); continue; }
      return { ok: false, reason: "fetch_error", message: e.message };
    }
  }
}

async function main() {
  const totalAgents = parseInt(process.argv[2] ?? "10000", 10);
  const parentStore = process.argv[3] ?? "/tmp/simple-swarm-parent";
  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const parentAccount = privateKeyToAccount(parent.privateKey as `0x${string}`);
  const parentSA = parent.smartAccount;
  const txLog = `/tmp/swarm-txhashes-recycle-${Date.now()}.txt`;

  const cohorts = Math.ceil(totalAgents / COHORT_SIZE);
  const fundRaw = Math.round(parseFloat(FUND_AMOUNT) * 1e6);

  log(`🚀 RECYCLE BLAST: ${totalAgents} agents in ${cohorts} cohorts of ${COHORT_SIZE}`);
  log(`   Fund: $${FUND_AMOUNT}/agent, ${ROUNDS_PER_COHORT} rounds/cohort, TX_WAVE=${TX_WAVE}`);
  log(`   Recycling: sweep → parent SA → refund next cohort`);

  writeFileSync(txLog, `# Recycle Blast — ${new Date().toISOString()}\n# ${totalAgents} agents in ${cohorts} cohorts × ${ROUNDS_PER_COHORT} rounds\n`);

  // Check starting balance
  const startBal = await safeFetch(`${LIGHTHOUSE}/balance/${parent.eoa}`);
  log(`Parent balance: ${startBal?.displayTotal ?? "unknown"}`);

  let totalFunded = 0, totalTxOk = 0, totalTxFail = 0, totalSwept = 0, totalFundBatches = 0;
  const allAgents: { eoa: string; privateKey: string }[] = [];
  const globalT0 = Date.now();

  // Single HD seed for the entire recycle blast
  const mnemonic = createMnemonic();
  const seedDir = join(homedir(), ".simple", "swarm-seeds");
  mkdirSync(seedDir, { recursive: true });
  const seedPath = join(seedDir, `swarm-recycle-${totalAgents}-${Date.now()}.json`);
  writeFileSync(seedPath, JSON.stringify({ mnemonic, totalAgents, cohortSize: COHORT_SIZE, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  log(`🔑 Seed saved: ${seedPath}`);
  log(`   Back this up. All ${totalAgents} agent keys can be recovered from this seed.`);

  for (let c = 0; c < cohorts; c++) {
    const cohortStart = Date.now();
    const remaining = totalAgents - c * COHORT_SIZE;
    const count = Math.min(COHORT_SIZE, remaining);

    log(`\n── Cohort ${c + 1}/${cohorts}: ${count} agents ──`);

    // Generate from HD seed (global index = c * COHORT_SIZE + i)
    const agents: Agent[] = Array.from({ length: count }, (_, i) => {
      const globalIdx = c * COHORT_SIZE + i;
      const keys = deriveKeys(mnemonic, globalIdx);
      const pk = keys.evmPrivateKeyHex;
      return { index: globalIdx, eoa: privateKeyToAccount(pk).address, privateKey: pk, balance: 0 };
    });
    allAgents.push(...agents.map(a => ({ eoa: a.eoa, privateKey: a.privateKey })));

    // Derive SAs
    const saMap = new Map<string, string>();
    for (let i = 0; i < count; i += 50) {
      const wave = agents.slice(i, i + 50);
      await Promise.all(wave.map(async (a) => {
        try {
          const d = await safeFetch(`${LIGHTHOUSE}/balance/${a.eoa}`);
          if (d?.sa) saMap.set(a.eoa, d.sa);
        } catch {}
      }));
    }

    // Fund
    let funded = 0, fundBatches = 0;
    for (let i = 0; i < count; i += FUND_BATCH) {
      const batch = agents.slice(i, i + FUND_BATCH);
      const bn = Math.floor(i / FUND_BATCH) + 1;

      for (let attempt = 0; attempt < 8; attempt++) {
        const prep = await safeFetch(`${LIGHTHOUSE}/send/batch/prepare`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: parent.eoa, recipients: batch.map(a => ({ to: saMap.get(a.eoa) ?? a.eoa, amount: FUND_AMOUNT })) }),
        });

        if (!prep?.ok) {
          if (prep?.reason === "insufficient_balance") {
            log(`  ⚠ OUT OF FUNDS at batch ${bn} — aborting cohort`);
            i = count;
            break;
          }
          if (attempt < 7) { await sleep(5000); continue; }
          log(`  ⚠ Prep failed batch ${bn}: ${prep?.reason ?? "unknown"}`);
          break;
        }

        const sig = await parentAccount.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const exec = await safeFetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });

        if (exec?.ok) {
          funded += batch.length;
          fundBatches++;
          batch.forEach(a => a.balance = fundRaw);
          appendFileSync(txLog, `C${c + 1} FUND batch${bn}: ${exec.txHash}\n`);
          break;
        }
        if (attempt < 7) {
          await sleep(5000);
        }
      }
      if (bn % 10 === 0) log(`  Fund: ${funded}/${count}`);
      await sleep(300);
    }
    totalFunded += funded;
    totalFundBatches += fundBatches;
    log(`  Funded ${funded}/${count}`);

    // P2P rounds
    const fundedAgents = agents.filter(a => a.balance > 0);
    let cohortOk = 0, cohortFail = 0;

    for (let round = 1; round <= ROUNDS_PER_COHORT; round++) {
      const roundT0 = Date.now();
      let roundOk = 0, roundFail = 0;

      for (let w = 0; w < fundedAgents.length; w += TX_WAVE) {
        const wave = fundedAgents.slice(w, w + TX_WAVE);
        await Promise.all(wave.map(async (agent) => {
          try {
            let peer;
            do { peer = fundedAgents[Math.floor(Math.random() * fundedAgents.length)]; } while (peer.eoa === agent.eoa && fundedAgents.length > 1);

            const account = privateKeyToAccount(agent.privateKey);
            const peerSA = saMap.get(peer.eoa) ?? peer.eoa;
            const prep = await safeFetch(`${LIGHTHOUSE}/send/prepare`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ from: agent.eoa, to: peerSA, amount: "0.0001" }),
            });
            if (!prep?.ok) { roundFail++; return; }

            const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
            const exec = await safeFetch(`${LIGHTHOUSE}/send/execute`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
            });
            if (exec?.ok) {
              roundOk++;
              appendFileSync(txLog, `C${c + 1} R${round} ${agent.eoa.slice(0, 10)}→${peer.eoa.slice(0, 10)}: ${exec.txHash}\n`);
            } else roundFail++;
          } catch { roundFail++; }
        }));
      }
      cohortOk += roundOk;
      cohortFail += roundFail;
      const roundMs = Date.now() - roundT0;
      log(`  R${round}: ${roundOk} ✅ ${roundFail} ❌ (${(roundMs / 1000).toFixed(0)}s, ${(roundOk / (roundMs / 1000)).toFixed(1)} tx/s)`);
    }
    totalTxOk += cohortOk;
    totalTxFail += cohortFail;

    // Sweep back to parent SA
    let swept = 0;
    for (let w = 0; w < fundedAgents.length; w += TX_WAVE) {
      const wave = fundedAgents.slice(w, w + TX_WAVE);
      await Promise.all(wave.map(async (agent) => {
        try {
          const bal = await safeFetch(`${LIGHTHOUSE}/balance/${agent.eoa}`);
          const saBalance = BigInt(bal?.balances?.sa ?? "0");
          if (saBalance <= 100n) return;
          const account = privateKeyToAccount(agent.privateKey);
          const amt = (Number(saBalance) / 1e6).toFixed(6);
          const prep = await safeFetch(`${LIGHTHOUSE}/send/prepare`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: agent.eoa, to: parentSA, amount: amt }),
          });
          if (!prep?.ok) return;
          const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
          const exec = await safeFetch(`${LIGHTHOUSE}/send/execute`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
          });
          if (exec?.ok) {
            swept++;
            appendFileSync(txLog, `C${c + 1} SWEEP ${agent.eoa.slice(0, 10)}→parent: ${exec.txHash}\n`);
          }
        } catch {}
      }));
    }
    totalSwept += swept;

    const cohortSec = (Date.now() - cohortStart) / 1000;
    const cohortTxs = fundBatches + cohortOk + swept;
    log(`  Cohort ${c + 1} done: ${cohortTxs} txs in ${cohortSec.toFixed(0)}s — swept ${swept} agents back`);

    // Check parent balance for next cohort
    const parentBal = await safeFetch(`${LIGHTHOUSE}/balance/${parent.eoa}`);
    log(`  Parent: ${parentBal?.displayTotal ?? "??"}`);
  }

  // Save all agent keys
  const agentFile = `/tmp/swarm-blast-agents-${totalAgents}-recycle-${Date.now()}.json`;
  writeFileSync(agentFile, JSON.stringify(allAgents));

  const totalSec = (Date.now() - globalT0) / 1000;
  const totalTxs = totalFundBatches + totalTxOk + totalSwept;
  const endBal = await safeFetch(`${LIGHTHOUSE}/balance/${parent.eoa}`);
  const health = await safeFetch(`${LIGHTHOUSE}/health`);

  log(`\n${"=".repeat(60)}`);
  log(`RECYCLE BLAST SUMMARY`);
  log(`${"=".repeat(60)}`);
  log(`Total agents: ${totalFunded}`);
  log(`Cohorts: ${cohorts} × ${COHORT_SIZE}`);
  log(`On-chain transactions:`);
  log(`  Fund batches: ${totalFundBatches}`);
  log(`  Peer-to-peer: ${totalTxOk} (${totalTxFail} failed)`);
  log(`  Sweeps: ${totalSwept}`);
  log(`  TOTAL: ${totalTxs} real on-chain txs`);
  log(`P2P success: ${totalTxOk}/${totalTxOk + totalTxFail} (${((totalTxOk / (totalTxOk + totalTxFail)) * 100).toFixed(2)}%)`);
  log(`Total runtime: ${totalSec.toFixed(0)}s (${(totalSec / 60).toFixed(1)} min)`);
  log(`Agent keys: ${agentFile}`);
  log(`Tx hashes: ${txLog}`);
  log(`Parent: ${endBal?.displayTotal ?? "unknown"}`);
  log(`Pool: ${health?.balanceUsd ?? "unknown"}`);
  if (sigTermCount > 0) log(`SIGTERMs survived: ${sigTermCount}`);
  log(`${"=".repeat(60)}`);
}

main().catch((e) => { log(`FATAL: ${e.message}`); process.exit(1); });
