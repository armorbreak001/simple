// Full swarm run: generate → register → fund → transact → sweep
// Usage: npx tsx tests/swarm/run.ts <count> <parent-store>
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const LIGHTHOUSE_EOA = "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb";
const FUND_BATCH = 10;
const SEND_WAVE = 5;

interface Agent { index: number; eoa: string; privateKey: `0x${string}`; }

function log(msg: string) { console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`); }

async function main() {
  const count = parseInt(process.argv[2] ?? "100", 10);
  const parentStore = process.argv[3] ?? "/tmp/simple-swarm-parent";
  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const parentAccount = privateKeyToAccount(parent.privateKey as `0x${string}`);

  log(`=== Swarm Run: ${count} agents ===`);

  // ── Phase 1: Generate ──
  const agents: Agent[] = Array.from({ length: count }, (_, i) => {
    const pk = generatePrivateKey();
    return { index: i, eoa: privateKeyToAccount(pk).address, privateKey: pk };
  });
  writeFileSync("/tmp/swarm-run-agents.json", JSON.stringify(agents));
  log(`Phase 1: Generated ${count} wallets`);

  // ── Phase 2: Register (so batch-fund routes to SAs) ──
  let regOk = 0;
  const REG_WAVE = 50;
  for (let i = 0; i < count; i += REG_WAVE) {
    const wave = agents.slice(i, i + REG_WAVE);
    await Promise.all(wave.map(async (a) => {
      try {
        const res = await fetch(`${LIGHTHOUSE}/agent/register`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: a.eoa }),
        });
        const d = (await res.json()) as any;
        if (d.ok) regOk++;
      } catch {}
    }));
  }
  log(`Phase 2: Registered ${regOk}/${count}`);

  // ── Phase 3: Fund from parent ──
  let funded = 0, fundFail = 0;
  const fundT0 = Date.now();
  for (let i = 0; i < count; i += FUND_BATCH) {
    const batch = agents.slice(i, i + FUND_BATCH);
    const batchNum = Math.floor(i / FUND_BATCH) + 1;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const prepRes = await fetch(`${LIGHTHOUSE}/send/batch/prepare`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: parent.eoa, recipients: batch.map(a => ({ to: a.eoa, amount: "0.001" })) }),
        });
        const prep = (await prepRes.json()) as any;
        if (!prep.ok) {
          if (prep.reason === "insufficient_balance") { log(`  Insufficient balance at batch ${batchNum}`); break; }
          if (attempt === 0) { await new Promise(r => setTimeout(r, 2000)); continue; }
          fundFail += batch.length; break;
        }
        const sig = await parentAccount.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });
        const exec = (await execRes.json()) as any;
        if (exec.ok) { funded += batch.length; break; }
        else if (attempt === 0) { await new Promise(r => setTimeout(r, 2000)); continue; }
        else fundFail += batch.length;
      } catch {
        if (attempt === 0) { await new Promise(r => setTimeout(r, 2000)); continue; }
        fundFail += batch.length;
      }
    }
    if (batchNum % 10 === 0) log(`  Fund: ${funded}/${count} (batch ${batchNum})`);
  }
  log(`Phase 3: ${funded} funded, ${fundFail} failed (${((Date.now() - fundT0) / 1000).toFixed(0)}s)`);

  // ── Phase 4: Transact — 3 rounds of peer-to-peer sends ──
  let txOk = 0, txFail = 0, txSkip = 0;
  const txT0 = Date.now();
  const fundedAgents = agents.slice(0, funded); // only transact with funded agents
  const TX_ROUNDS = 3;

  for (let round = 0; round < TX_ROUNDS; round++) {
    for (let w = 0; w < fundedAgents.length; w += SEND_WAVE) {
      const wave = fundedAgents.slice(w, w + SEND_WAVE);
      await Promise.all(wave.map(async (agent) => {
        try {
          let peer;
          do { peer = fundedAgents[Math.floor(Math.random() * fundedAgents.length)]; } while (peer.eoa === agent.eoa && fundedAgents.length > 1);
          const account = privateKeyToAccount(agent.privateKey);
          const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: agent.eoa, to: peer.eoa, amount: "0.0001" }),
          });
          const prep = (await prepRes.json()) as any;
          if (!prep.ok) { txSkip++; return; }
          const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
          const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
          });
          const exec = (await execRes.json()) as any;
          if (exec.ok) txOk++;
          else txFail++;
        } catch { txFail++; }
      }));
    }
    log(`  Round ${round + 1}/${TX_ROUNDS}: ${txOk} sent, ${txFail} failed, ${txSkip} skipped`);
  }
  log(`Phase 4: ${txOk} transactions in ${((Date.now() - txT0) / 1000).toFixed(0)}s`);

  // ── Phase 5: Sweep back to lighthouse ──
  let swept = 0, sweepSkip = 0;
  for (let w = 0; w < fundedAgents.length; w += SEND_WAVE) {
    const wave = fundedAgents.slice(w, w + SEND_WAVE);
    await Promise.all(wave.map(async (agent) => {
      try {
        const balRes = await fetch(`${LIGHTHOUSE}/balance/${agent.eoa}`);
        const bal = (await balRes.json()) as any;
        const saBalance = BigInt(bal?.balances?.sa ?? "0");
        if (saBalance <= 100n) { sweepSkip++; return; } // skip dust
        const account = privateKeyToAccount(agent.privateKey);
        const amount = (Number(saBalance) / 1e6).toFixed(6);
        const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: agent.eoa, to: LIGHTHOUSE_EOA, amount }),
        });
        const prep = (await prepRes.json()) as any;
        if (!prep.ok) { sweepSkip++; return; }
        const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });
        const exec = (await execRes.json()) as any;
        if (exec.ok) swept++;
      } catch {}
    }));
    if (w % 100 === 0 && w > 0) log(`  Sweep: ${swept} returned`);
  }
  log(`Phase 5: ${swept} swept back to lighthouse`);

  // ── Summary ──
  const totalTxs = funded + txOk + swept; // fund batches + p2p sends + sweeps
  const health = await fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as any;
  const parentBal = await fetch(`${LIGHTHOUSE}/balance/${parent.eoa}`).then(r => r.json()) as any;

  log(`\n=== SUMMARY ===`);
  log(`Agents: ${count} generated, ${funded} funded`);
  log(`On-chain txs: ${Math.ceil(funded / FUND_BATCH)} fund + ${txOk} p2p + ${swept} sweep = ${Math.ceil(funded / FUND_BATCH) + txOk + swept} total`);
  log(`Pool: ${health.balanceUsd} (${health.dripsRemaining} drips)`);
  log(`Parent: ${parentBal.displayTotal}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
