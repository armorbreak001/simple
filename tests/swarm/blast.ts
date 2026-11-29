// High-volume transaction blaster. Every tx is real on-chain with a tx hash.
// Usage: npx tsx tests/swarm/blast.ts <agent-count> <rounds> <parent-store>
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync, appendFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const LIGHTHOUSE_EOA = "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb";
const FUND_BATCH = 10;
const TX_WAVE = 10; // concurrent sends per wave

interface Agent { index: number; eoa: string; privateKey: `0x${string}`; balance: number; }

const LOG_FILE = "/tmp/swarm-blast-output.log";
function log(msg: string) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  console.log(line);
  appendFileSync(LOG_FILE, line + "\n");
}

async function main() {
  const count = parseInt(process.argv[2] ?? "500", 10);
  const rounds = parseInt(process.argv[3] ?? "10", 10);
  const parentStore = process.argv[4] ?? "/tmp/simple-swarm-parent";
  const runId = process.argv[5] ?? "0";
  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const parentAccount = privateKeyToAccount(parent.privateKey as `0x${string}`);
  const txLog = `/tmp/swarm-txhashes-${runId}.txt`;

  // Clear tx log
  writeFileSync(txLog, `# Swarm Transaction Hashes — ${new Date().toISOString()}\n# ${count} agents × ${rounds} rounds\n`);

  log(`🚀 BLAST: ${count} agents × ${rounds} rounds = target ${count * rounds} on-chain txs`);

  // ── Phase 1: Generate ──
  const agents: Agent[] = Array.from({ length: count }, (_, i) => {
    const pk = generatePrivateKey();
    return { index: i, eoa: privateKeyToAccount(pk).address, privateKey: pk, balance: 0 };
  });
  writeFileSync("/tmp/swarm-blast-agents.json", JSON.stringify(agents));
  log(`Generated ${count} wallets`);

  // ── Phase 2: Derive SA addresses (so we can fund SAs directly) ──
  const saMap = new Map<string, string>(); // eoa → sa
  for (let i = 0; i < count; i += 50) {
    const wave = agents.slice(i, i + 50);
    await Promise.all(wave.map(async (a) => {
      try {
        const r = await fetch(`${LIGHTHOUSE}/balance/${a.eoa}`);
        const d = (await r.json()) as any;
        if (d.sa) saMap.set(a.eoa, d.sa);
      } catch {}
    }));
  }
  log(`Derived ${saMap.size}/${count} SA addresses`);

  // ── Phase 3: Fund — $0.002 each so agents can do 10+ rounds ──
  let funded = 0;
  const fundT0 = Date.now();
  for (let i = 0; i < count; i += FUND_BATCH) {
    const batch = agents.slice(i, i + FUND_BATCH);
    const bn = Math.floor(i / FUND_BATCH) + 1;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const prepRes = await fetch(`${LIGHTHOUSE}/send/batch/prepare`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: parent.eoa, recipients: batch.map(a => ({ to: saMap.get(a.eoa) ?? a.eoa, amount: "0.002" })) }),
        });
        const prep = (await prepRes.json()) as any;
        if (!prep.ok) {
          log(`  ⚠ Prep failed batch ${bn} attempt ${attempt}: ${prep.reason ?? JSON.stringify(prep)}`);
          if (prep.reason === "insufficient_balance") { log(`  OUT OF FUNDS at batch ${bn}`); i = count; break; }
          if (attempt === 0) { await new Promise(r => setTimeout(r, 2000)); continue; }
          break;
        }
        const sig = await parentAccount.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });
        const exec = (await execRes.json()) as any;
        if (exec.ok) {
          funded += batch.length;
          batch.forEach(a => a.balance = 2000);
          appendFileSync(txLog, `FUND batch${bn}: ${exec.txHash}\n`);
          // Register funded agents so p2p routing sends to SA
          await Promise.all(batch.map(async (a: Agent) => {
            try { await fetch(`${LIGHTHOUSE}/agent/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: a.eoa }) }); } catch {}
          }));
          break;
        }
        log(`  ⚠ Exec failed batch ${bn} attempt ${attempt}: ${exec.reason ?? JSON.stringify(exec)}`);
        if (attempt === 0) await new Promise(r => setTimeout(r, 2000));
      } catch (e: any) {
        log(`  ⚠ Exception batch ${bn} attempt ${attempt}: ${e.message}`);
        if (attempt === 0) await new Promise(r => setTimeout(r, 2000));
      }
    }
    if (bn % 20 === 0) log(`  Fund: ${funded}/${count} (${((Date.now() - fundT0) / 1000).toFixed(0)}s)`);
  }
  log(`Funded ${funded} agents ($${(funded * 0.002).toFixed(3)}) in ${((Date.now() - fundT0) / 1000).toFixed(0)}s`);

  // ── Phase 4: BLAST — real peer-to-peer transactions ──
  const fundedAgents = agents.filter(a => a.balance > 0);
  let txOk = 0, txFail = 0;
  const txT0 = Date.now();
  const amount = "0.0001"; // $0.0001 per send — tiny, 20 sends possible per agent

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
          const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: agent.eoa, to: peerSA, amount }),
          });
          const prep = (await prepRes.json()) as any;
          if (!prep.ok) { roundFail++; return; }

          const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
          const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
          });
          const exec = (await execRes.json()) as any;
          if (exec.ok) {
            roundOk++;
            appendFileSync(txLog, `TX r${round} ${agent.eoa.slice(0,10)}→${peer.eoa.slice(0,10)}: ${exec.txHash}\n`);
          } else roundFail++;
        } catch { roundFail++; }
      }));
    }
    txOk += roundOk;
    txFail += roundFail;
    const roundMs = Date.now() - roundT0;
    log(`  Round ${round}/${rounds}: ${roundOk} ✅ ${roundFail} ❌ (${(roundMs / 1000).toFixed(0)}s, ${(roundOk / (roundMs / 1000)).toFixed(0)} tx/s)`);
  }
  log(`BLAST: ${txOk} transactions in ${((Date.now() - txT0) / 1000).toFixed(0)}s`);

  // ── Phase 5: Sweep back ──
  let swept = 0;
  for (let w = 0; w < fundedAgents.length; w += TX_WAVE) {
    const wave = fundedAgents.slice(w, w + TX_WAVE);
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
        if (exec.ok) {
          swept++;
          appendFileSync(txLog, `SWEEP ${agent.eoa.slice(0,10)}→lighthouse: ${exec.txHash}\n`);
        }
      } catch {}
    }));
  }
  log(`Swept ${swept} agents back to lighthouse`);

  // ── Summary ──
  const totalOnChain = Math.ceil(funded / FUND_BATCH) + txOk + swept;
  const health = await fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as any;
  const parentBal = await fetch(`${LIGHTHOUSE}/balance/${parent.eoa}`).then(r => r.json()) as any;

  log(`\n${"=".repeat(60)}`);
  log(`SUMMARY`);
  log(`${"=".repeat(60)}`);
  log(`Agents: ${funded} funded`);
  log(`On-chain transactions:`);
  log(`  Fund batches: ${Math.ceil(funded / FUND_BATCH)}`);
  log(`  Peer-to-peer: ${txOk} (${txFail} failed)`);
  log(`  Sweeps: ${swept}`);
  log(`  TOTAL: ${totalOnChain} real on-chain txs`);
  log(`Tx hashes logged: ${txLog}`);
  log(`Pool: ${health.balanceUsd}`);
  log(`Parent: ${parentBal.displayTotal}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
