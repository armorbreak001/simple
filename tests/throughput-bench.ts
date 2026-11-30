/**
 * Throughput benchmark: individual vs batch execute
 *
 * Creates N test wallets, funds them, then measures:
 *   1. Individual /send/execute calls (old path)
 *   2. /send/batch/execute (new path from #43)
 *
 * Usage: npx tsx tests/throughput-bench.ts [agents=10]
 */
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const LIGHTHOUSE = process.env.LIGHTHOUSE_URL ?? "https://api.superdupersimple.com";
const AGENT_COUNT = parseInt(process.argv[2] ?? "10", 10);
const LIGHTHOUSE_EOA = "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb";

interface Agent {
  privateKey: `0x${string}`;
  eoa: string;
  funded: boolean;
}

function log(msg: string) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

async function createAgents(count: number): Promise<Agent[]> {
  const agents: Agent[] = [];
  for (let i = 0; i < count; i++) {
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    agents.push({ privateKey: key, eoa: account.address, funded: false });
  }
  return agents;
}

async function fundAgents(agents: Agent[]): Promise<number> {
  let funded = 0;
  // Fund in waves of 5
  for (let i = 0; i < agents.length; i += 5) {
    const wave = agents.slice(i, i + 5);
    await Promise.all(wave.map(async (agent) => {
      try {
        const res = await fetch(`${LIGHTHOUSE}/fund`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: agent.eoa }),
        });
        const body = await res.json() as { ok: boolean };
        if (body.ok) { agent.funded = true; funded++; }
      } catch {}
    }));
  }
  return funded;
}

async function prepareSend(agent: Agent, to: string, amount: string) {
  const res = await fetch(`${LIGHTHOUSE}/send/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: agent.eoa, to, amount }),
  });
  return res.json() as Promise<{ ok: boolean; sessionId?: string; userOpHash?: string; reason?: string }>;
}

async function signOp(agent: Agent, userOpHash: string) {
  const account = privateKeyToAccount(agent.privateKey);
  return account.signMessage({ message: { raw: userOpHash as `0x${string}` } });
}

// ── Test 1: Individual execute (old path) ──
async function testIndividualExecute(agents: Agent[]): Promise<{ txs: number; ms: number; tps: number }> {
  const funded = agents.filter(a => a.funded);
  const pairs = funded.slice(0, Math.floor(funded.length / 2)).map((sender, i) => ({
    sender,
    receiver: funded[funded.length - 1 - i],
  }));

  log(`Individual: ${pairs.length} sends...`);
  const t0 = Date.now();
  let succeeded = 0;

  // Prepare all in parallel
  const prepared = await Promise.all(pairs.map(async ({ sender, receiver }) => {
    try {
      const prep = await prepareSend(sender, receiver.eoa, "0.001");
      if (!prep.ok || !prep.userOpHash) return null;
      const signature = await signOp(sender, prep.userOpHash);
      return { sessionId: prep.sessionId!, signature };
    } catch { return null; }
  }));

  const valid = prepared.filter((p): p is NonNullable<typeof p> => p !== null);
  const prepMs = Date.now() - t0;
  log(`  Prepared ${valid.length}/${pairs.length} in ${prepMs}ms`);

  // Execute INDIVIDUALLY (sequential waves of 5)
  const t1 = Date.now();
  for (let i = 0; i < valid.length; i += 5) {
    const wave = valid.slice(i, i + 5);
    await Promise.all(wave.map(async (op) => {
      try {
        const res = await fetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: op.sessionId, signature: op.signature }),
        });
        const body = await res.json() as { ok: boolean };
        if (body.ok) succeeded++;
      } catch {}
    }));
  }
  const execMs = Date.now() - t1;
  const totalMs = Date.now() - t0;
  const tps = succeeded > 0 ? succeeded / (totalMs / 1000) : 0;

  log(`  Execute: ${succeeded}/${valid.length} in ${execMs}ms`);
  log(`  Total: ${totalMs}ms → ${tps.toFixed(1)} tx/s`);

  return { txs: succeeded, ms: totalMs, tps };
}

// ── Test 2: Batch execute (new path) ──
async function testBatchExecute(agents: Agent[]): Promise<{ txs: number; ms: number; tps: number }> {
  const funded = agents.filter(a => a.funded);
  const pairs = funded.slice(0, Math.floor(funded.length / 2)).map((sender, i) => ({
    sender,
    receiver: funded[funded.length - 1 - i],
  }));

  log(`Batch: ${pairs.length} sends...`);
  const t0 = Date.now();
  let succeeded = 0;

  // Prepare all in parallel
  const prepared = await Promise.all(pairs.map(async ({ sender, receiver }) => {
    try {
      const prep = await prepareSend(sender, receiver.eoa, "0.001");
      if (!prep.ok || !prep.userOpHash) return null;
      const signature = await signOp(sender, prep.userOpHash);
      return { sessionId: prep.sessionId!, signature };
    } catch { return null; }
  }));

  const valid = prepared.filter((p): p is NonNullable<typeof p> => p !== null);
  const prepMs = Date.now() - t0;
  log(`  Prepared ${valid.length}/${pairs.length} in ${prepMs}ms`);

  // Execute ALL via batch endpoint (single HTTP call)
  const t1 = Date.now();
  try {
    const res = await fetch(`${LIGHTHOUSE}/send/batch/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operations: valid.map(op => ({ sessionId: op.sessionId, signature: op.signature })) }),
    });
    const body = await res.json() as { ok: boolean; succeeded?: number; failed?: number; results?: { ok: boolean }[] };
    succeeded = body.succeeded ?? 0;
  } catch {}
  const execMs = Date.now() - t1;
  const totalMs = Date.now() - t0;
  const tps = succeeded > 0 ? succeeded / (totalMs / 1000) : 0;

  log(`  Execute: ${succeeded}/${valid.length} in ${execMs}ms`);
  log(`  Total: ${totalMs}ms → ${tps.toFixed(1)} tx/s`);

  return { txs: succeeded, ms: totalMs, tps };
}

// ── Main ──
async function main() {
  log(`=== Throughput Benchmark: ${AGENT_COUNT} agents ===`);
  log(`Lighthouse: ${LIGHTHOUSE}`);

  // Create and fund agents
  log(`Creating ${AGENT_COUNT} agents...`);
  const agents = await createAgents(AGENT_COUNT);

  log(`Funding...`);
  const funded = await fundAgents(agents);
  log(`Funded: ${funded}/${AGENT_COUNT}`);

  if (funded < 4) {
    log("Not enough funded agents (need at least 4). Check faucet.");
    process.exit(1);
  }

  // Split agents: half for individual test, half for batch test
  const half = Math.floor(funded / 2);
  const fundedAgents = agents.filter(a => a.funded);
  const groupA = fundedAgents.slice(0, half * 2); // even number for pairing
  const groupB = fundedAgents; // reuse all for batch (they'll have different nonces)

  // Wait a moment for funding to settle
  log("Waiting 3s for funding to settle...");
  await new Promise(r => setTimeout(r, 3000));

  // Test 1: Individual execute
  const individual = await testIndividualExecute(groupA);

  // Wait between tests
  log("Waiting 3s between tests...");
  await new Promise(r => setTimeout(r, 3000));

  // Test 2: Batch execute
  const batch = await testBatchExecute(groupB);

  // Results
  log("");
  log("╔═══════════════════════════════════════════════════╗");
  log("║         THROUGHPUT BENCHMARK RESULTS              ║");
  log("╠═══════════════════════════════════════════════════╣");
  log(`║ Agents: ${AGENT_COUNT.toString().padStart(4)}                                      ║`);
  log(`║                                                   ║`);
  log(`║ Individual /send/execute:                         ║`);
  log(`║   ${individual.txs} txs in ${(individual.ms / 1000).toFixed(1)}s = ${individual.tps.toFixed(1)} tx/s`.padEnd(52) + "║");
  log(`║                                                   ║`);
  log(`║ Batch /send/batch/execute:                        ║`);
  log(`║   ${batch.txs} txs in ${(batch.ms / 1000).toFixed(1)}s = ${batch.tps.toFixed(1)} tx/s`.padEnd(52) + "║");
  log(`║                                                   ║`);
  if (individual.tps > 0 && batch.tps > 0) {
    const speedup = batch.tps / individual.tps;
    log(`║ Speedup: ${speedup.toFixed(1)}×`.padEnd(52) + "║");
  }
  log("╚═══════════════════════════════════════════════════╝");

  // Return funds to lighthouse
  log("\nReturning funds to @lighthouse...");
  let returned = 0;
  for (const agent of fundedAgents) {
    try {
      const prep = await prepareSend(agent, LIGHTHOUSE_EOA, "0.005");
      if (!prep.ok || !prep.userOpHash) continue;
      const sig = await signOp(agent, prep.userOpHash);
      const res = await fetch(`${LIGHTHOUSE}/send/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
      });
      const body = await res.json() as { ok: boolean };
      if (body.ok) returned++;
    } catch {}
  }
  log(`Returned: ${returned}/${fundedAgents.length} agents swept back`);
}

main().catch(e => { console.error(e); process.exit(1); });
