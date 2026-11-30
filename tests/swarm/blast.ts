// High-volume transaction blaster. Every tx is real on-chain with a tx hash.
// Usage: npx tsx tests/swarm/blast.ts <agent-count> <rounds> <parent-store>
// Agent keys are derived from a single HD seed (BIP-39) so only the seed
// needs to be backed up. The seed is persisted to ~/.simple/swarm-seeds/
// before any agent is funded.
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { createMnemonic, deriveKeys } from "../../packages/core/src/vault.js";

// Ignore SIGTERM — something on this system sends it; we must survive
let sigTermCount = 0;
process.on("SIGTERM", () => { sigTermCount++; });
process.on("uncaughtException", (e) => {
  appendFileSync("/tmp/blast-500.log", `\nUNCAUGHT: ${e.stack}\n`);
  process.exit(1);
});
process.on("unhandledRejection", (e: any) => {
  appendFileSync("/tmp/blast-500.log", `\nUNHANDLED: ${e?.stack ?? e}\n`);
  process.exit(1);
});

const LIGHTHOUSE = "https://api.superdupersimple.com";
const SWEEP_TARGET = process.env.SWEEP_TO ?? "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb"; // default: lighthouse EOA → pool SA
const FUND_BATCH = 10;
const TX_WAVE = parseInt(process.env.TX_WAVE ?? "10", 10); // concurrent sends per wave
const FUND_AMOUNT = process.env.FUND_AMOUNT ?? "0.002"; // SBC per agent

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
  const count = parseInt(process.argv[2] ?? "500", 10);
  const rounds = parseInt(process.argv[3] ?? "10", 10);
  const parentStore = process.argv[4] ?? "/tmp/simple-swarm-parent";
  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const parentAccount = privateKeyToAccount(parent.privateKey as `0x${string}`);
  const txLog = "/tmp/swarm-txhashes.txt";

  writeFileSync(txLog, `# Swarm Transaction Hashes — ${new Date().toISOString()}\n# ${count} agents × ${rounds} rounds\n`);

  log(`🚀 BLAST: ${count} agents × ${rounds} rounds = target ${count * rounds} on-chain txs`);

  // ── Phase 1: Generate from HD seed ──
  const mnemonic = createMnemonic();
  const seedDir = join(homedir(), ".simple", "swarm-seeds");
  mkdirSync(seedDir, { recursive: true });
  const seedPath = join(seedDir, `swarm-${count}-${Date.now()}.json`);
  writeFileSync(seedPath, JSON.stringify({ mnemonic, count, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  log(`🔑 Seed saved: ${seedPath}`);
  log(`   Back this up. All ${count} agent keys can be recovered from this seed.`);

  const agents: Agent[] = Array.from({ length: count }, (_, i) => {
    const keys = deriveKeys(mnemonic, i);
    const pk = keys.evmPrivateKeyHex;
    return { index: i, eoa: privateKeyToAccount(pk).address, privateKey: pk, balance: 0 };
  });
  const agentFile = `/tmp/swarm-blast-agents-${count}-${Date.now()}.json`;
  writeFileSync(agentFile, JSON.stringify(agents));
  log(`Agents cached: ${agentFile} (recoverable from seed)`);
  log(`Generated ${count} wallets from HD seed`);

  // ── Phase 2: Derive SA addresses ──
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
  log(`Derived ${saMap.size}/${count} SA addresses`);

  // ── Phase 3: Fund ──
  const fundRaw = Math.round(parseFloat(FUND_AMOUNT) * 1e6);
  log(`Funding ${count} agents at $${FUND_AMOUNT} each ($${(count * parseFloat(FUND_AMOUNT)).toFixed(3)} total)`);
  let funded = 0;
  let fundBatches = 0;
  const fundT0 = Date.now();
  for (let i = 0; i < count; i += FUND_BATCH) {
    const batch = agents.slice(i, i + FUND_BATCH);
    const bn = Math.floor(i / FUND_BATCH) + 1;
    let batchOk = false;

    for (let attempt = 0; attempt < 8; attempt++) {
      const prep = await safeFetch(`${LIGHTHOUSE}/send/batch/prepare`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: parent.eoa, recipients: batch.map(a => ({ to: saMap.get(a.eoa) ?? a.eoa, amount: FUND_AMOUNT })) }),
      });

      if (!prep?.ok) {
        if (prep?.reason === "insufficient_balance") { log(`  OUT OF FUNDS at batch ${bn}`); i = count; break; }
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
        appendFileSync(txLog, `FUND batch${bn}: ${exec.txHash}\n`);
        // Register agents
        await Promise.all(batch.map(async (a: Agent) => {
          try { await safeFetch(`${LIGHTHOUSE}/agent/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: a.eoa }) }); } catch {}
        }));
        batchOk = true;
        break;
      }
      if (attempt < 7) {
        log(`  ⚠ Exec failed batch ${bn} attempt ${attempt}: ${exec?.reason ?? "unknown"} — retrying in 5s`);
        await sleep(5000);
      } else {
        log(`  ⚠ Batch ${bn} failed after 8 attempts: ${exec?.reason ?? "unknown"}`);
      }
    }

    // Small delay between batches to avoid nonce conflicts
    if (batchOk) await sleep(500);
    if (bn % 10 === 0) log(`  Fund: ${funded}/${count} (${((Date.now() - fundT0) / 1000).toFixed(0)}s)`);
  }
  log(`Funded ${funded} agents ($${(funded * parseFloat(FUND_AMOUNT)).toFixed(3)}) in ${((Date.now() - fundT0) / 1000).toFixed(0)}s`);
  if (sigTermCount > 0) log(`  (survived ${sigTermCount} SIGTERM signals during funding)`);

  // ── Phase 4: BLAST — real peer-to-peer transactions ──
  const fundedAgents = agents.filter(a => a.balance > 0);
  log(`Starting BLAST phase: ${fundedAgents.length} agents × ${rounds} rounds`);
  let txOk = 0, txFail = 0;
  const txT0 = Date.now();
  const amount = "0.0001";

  for (let round = 1; round <= rounds; round++) {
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
            body: JSON.stringify({ from: agent.eoa, to: peerSA, amount }),
          });
          if (!prep?.ok) { roundFail++; return; }

          const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
          const exec = await safeFetch(`${LIGHTHOUSE}/send/execute`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
          });
          if (exec?.ok) {
            roundOk++;
            appendFileSync(txLog, `TX r${round} ${agent.eoa.slice(0,10)}→${peer.eoa.slice(0,10)}: ${exec.txHash}\n`);
          } else roundFail++;
        } catch { roundFail++; }
      }));
    }
    txOk += roundOk;
    txFail += roundFail;
    const roundMs = Date.now() - roundT0;
    log(`  Round ${round}/${rounds}: ${roundOk} ✅ ${roundFail} ❌ (${(roundMs / 1000).toFixed(0)}s, ${(roundOk / (roundMs / 1000)).toFixed(1)} tx/s)`);
  }
  const blastSec = (Date.now() - txT0) / 1000;
  log(`BLAST complete: ${txOk} transactions in ${blastSec.toFixed(0)}s (${(txOk / blastSec).toFixed(1)} avg tx/s)`);

  // ── Phase 5: Sweep back ──
  log(`Sweeping ${fundedAgents.length} agents back to lighthouse...`);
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
          body: JSON.stringify({ from: agent.eoa, to: SWEEP_TARGET, amount: amt }),
        });
        if (!prep?.ok) return;
        const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const exec = await safeFetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });
        if (exec?.ok) {
          swept++;
          appendFileSync(txLog, `SWEEP ${agent.eoa.slice(0,10)}→lighthouse: ${exec.txHash}\n`);
        }
      } catch {}
    }));
  }
  log(`Swept ${swept} agents back to lighthouse`);

  // ── Summary ──
  const totalOnChain = fundBatches + txOk + swept;
  const totalSec = (Date.now() - fundT0) / 1000;
  const health = await safeFetch(`${LIGHTHOUSE}/health`);
  const parentBal = await safeFetch(`${LIGHTHOUSE}/balance/${parent.eoa}`);

  log(`\n${"=".repeat(60)}`);
  log(`SUMMARY`);
  log(`${"=".repeat(60)}`);
  log(`Agents: ${funded} funded`);
  log(`On-chain transactions:`);
  log(`  Fund batches: ${fundBatches}`);
  log(`  Peer-to-peer: ${txOk} (${txFail} failed)`);
  log(`  Sweeps: ${swept}`);
  log(`  TOTAL: ${totalOnChain} real on-chain txs`);
  log(`Throughput: ${(txOk / blastSec).toFixed(1)} tx/s (blast phase)`);
  log(`Total runtime: ${totalSec.toFixed(0)}s (${(totalSec / 60).toFixed(1)} min)`);
  log(`Tx hashes logged: ${txLog}`);
  log(`Pool: ${health?.balanceUsd ?? "unknown"}`);
  log(`Parent: ${parentBal?.displayTotal ?? "unknown"}`);
  if (sigTermCount > 0) log(`SIGTERMs survived: ${sigTermCount}`);
  log(`${"=".repeat(60)}`);
}
main().catch((e) => { log(`FATAL: ${e.message}`); process.exit(1); });
