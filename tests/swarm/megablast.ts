// MEGABLAST: Fund all agents sequentially (no nonce contention), then
// run p2p rounds in parallel waves. Maximizes throughput.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync, appendFileSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const LIGHTHOUSE_EOA = "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb";
const FUND_BATCH = 10;
const WAVE = 20; // concurrent p2p sends per wave

interface Agent { index: number; eoa: string; sa: string; privateKey: `0x${string}`; }

function log(msg: string) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

async function main() {
  const count = parseInt(process.argv[2] ?? "50", 10);
  const rounds = parseInt(process.argv[3] ?? "100", 10);
  const parentStore = process.argv[4] ?? "/tmp/simple-swarm-parent";
  const runId = process.argv[5] ?? "mega";
  const parent = JSON.parse(readFileSync(`${parentStore}/wallet.json`, "utf8"));
  const parentAccount = privateKeyToAccount(parent.privateKey as `0x${string}`);
  const txLog = `/tmp/swarm-txhashes-${runId}.txt`;
  writeFileSync(txLog, `# MEGABLAST ${count}×${rounds} — ${new Date().toISOString()}\n`);

  log(`🚀 MEGABLAST: ${count} agents × ${rounds} rounds = target ${count * rounds} txs`);

  // Phase 1: Generate wallets
  const agents: Agent[] = Array.from({ length: count }, (_, i) => {
    const pk = generatePrivateKey();
    return { index: i, eoa: privateKeyToAccount(pk).address, sa: "", privateKey: pk };
  });
  log(`Generated ${count} wallets`);

  // Phase 2: Derive SAs (parallel, 50 at a time)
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
  log(`Derived ${withSA.length}/${count} SAs`);

  // Phase 3: Fund SEQUENTIALLY — no nonce contention
  const fundAmt = Math.max(0.002, rounds * 0.0001 * 2).toFixed(4); // 2x headroom
  let funded = 0;
  const fundT0 = Date.now();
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
          if (prep.reason === "insufficient_balance") { log(`OUT OF FUNDS at batch ${bn}`); i = withSA.length; break; }
          log(`  Fund batch ${bn} attempt ${attempt}: ${prep.reason}`);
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
          // Register for routing
          await Promise.all(batch.map(async (a) => {
            try { await fetch(`${LIGHTHOUSE}/agent/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: a.eoa }) }); } catch {}
          }));
          break;
        }
        log(`  Fund batch ${bn} exec fail: ${exec.reason}`);
        if (exec.reason === "nonce_conflict") {
          await fetch(`${LIGHTHOUSE}/nonce/reset/${parent.eoa}`, { method: "POST" });
          log(`  Nonce reset for parent wallet`);
        }
        await new Promise(r => setTimeout(r, 3000));
      } catch (e: any) {
        log(`  Fund batch ${bn} error: ${e.message}`);
        await new Promise(r => setTimeout(r, 3000));
      }
    }
    if (bn % 5 === 0) log(`  Funded ${funded}/${withSA.length} (${((Date.now() - fundT0) / 1000).toFixed(0)}s)`);
  }
  log(`Funded ${funded} agents ($${(funded * parseFloat(fundAmt)).toFixed(3)}) in ${((Date.now() - fundT0) / 1000).toFixed(0)}s`);

  // Phase 4: P2P BLAST — all agents transact in parallel waves
  const fundedAgents = withSA.slice(0, funded);
  let txOk = 0, txFail = 0;
  const txT0 = Date.now();
  const amount = "0.0001";

  for (let round = 1; round <= rounds; round++) {
    const roundT0 = Date.now();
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
      const elapsed = (Date.now() - txT0) / 1000;
      log(`  Round ${round}/${rounds}: total ${txOk}✅ ${txFail}❌ (${elapsed.toFixed(0)}s, ${(txOk / elapsed).toFixed(1)} tx/s)`);
    }
  }
  log(`BLAST: ${txOk} txs in ${((Date.now() - txT0) / 1000).toFixed(0)}s`);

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
  log(`Swept ${swept} agents`);

  const totalOnChain = Math.ceil(funded / FUND_BATCH) + txOk + swept;
  const health = await fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as any;
  const parentBal = await fetch(`${LIGHTHOUSE}/balance/${parent.eoa}`).then(r => r.json()) as any;
  log(`\n${"=".repeat(60)}`);
  log(`TOTAL: ${totalOnChain} on-chain txs | Pool: ${health.balanceUsd} | Parent: ${parentBal.displayTotal}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
