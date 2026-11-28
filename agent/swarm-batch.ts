#!/usr/bin/env npx tsx
/**
 * Batch swarm runner — funds and exercises agents in small groups (2-5)
 * to avoid shell timeouts. Accumulates results into a JSON report.
 *
 * Usage: npx tsx agent/swarm-batch.ts [total] [batchSize]
 */
import {
  createPublicClient, defineChain, encodeFunctionData, erc20Abi,
  http, parseAbi, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { toSimpleSmartAccount } from "permissionless/accounts";
import { createBundlerClient, createPaymasterClient } from "viem/account-abstraction";
import { writeFileSync, readFileSync, existsSync } from "node:fs";

const LIGHTHOUSE = "https://simple-lighthouse.brale-net.workers.dev";
const DIRECTORY = "https://simple-directory.brale-net.workers.dev";
const BRALE_API = "https://brale.network/api";
const RADIUS_RPC = "https://rpc.radiustech.xyz";
const RELAY_URL = "https://simple-relay.brale-net.workers.dev/rpc/radius";
const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;
const LIGHTHOUSE_SA = "0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1" as const;
const REPORT_FILE = "agent/swarm-report.json";

const factoryAbi = parseAbi(["function getAddress(address owner, uint256 salt) view returns (address)"]);
const radius = defineChain({
  id: 723487, name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: [RADIUS_RPC] } },
});
const rpc = createPublicClient({ chain: radius, transport: http(RADIUS_RPC) });

interface AgentResult {
  name: string; eoa: string; sa: string;
  funded: boolean; startBalance: number; endBalance: number;
  earned: number; spent: number; sends: number;
  bountyClaimed: string | null; serviceRegistered: boolean;
  walletTxCount: number; discoveries: string[];
  errors: string[]; drainedBack: number;
}

interface Report {
  startedAt: string; completedBatches: number; totalAgents: number;
  targetAgents: number; batchSize: number;
  funded: number; sends: number; sendErrors: number;
  bountiesClaimed: number; servicesRegistered: number;
  totalEarned: number; totalSpent: number; totalDrained: number;
  apiQueries: number; errors: string[];
  uniqueErrors: Record<string, number>;
  agents: AgentResult[];
  lighthouseBalance: string;
  marketplaceServices: number;
  durationSec: number;
}

function loadReport(): Report {
  if (existsSync(REPORT_FILE)) {
    try { return JSON.parse(readFileSync(REPORT_FILE, "utf-8")); } catch {}
  }
  return {
    startedAt: new Date().toISOString(), completedBatches: 0, totalAgents: 0,
    targetAgents: 0, batchSize: 0, funded: 0, sends: 0, sendErrors: 0,
    bountiesClaimed: 0, servicesRegistered: 0,
    totalEarned: 0, totalSpent: 0, totalDrained: 0,
    apiQueries: 0, errors: [], uniqueErrors: {}, agents: [],
    lighthouseBalance: "0", marketplaceServices: 0, durationSec: 0,
  };
}

function saveReport(r: Report) {
  writeFileSync(REPORT_FILE, JSON.stringify(r, null, 2));
}

function createSignedFetch(relayUrl: string, privateKey: Hex, eoaAddress: Hex): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const account = privateKeyToAccount(privateKey);
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if (!url.startsWith(relayUrl)) return fetch(input, init);
    const ts = Date.now().toString();
    const pathname = new URL(url).pathname;
    const bodyStr = typeof init?.body === "string" ? init.body : null;
    let bodyHash = "empty";
    if (bodyStr) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bodyStr));
      bodyHash = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
    const sig = await account.signMessage({ message: `simple:${ts}:${pathname}:${bodyHash}` });
    const headers = new Headers(init?.headers);
    headers.set("X-Simple-Address", eoaAddress);
    headers.set("X-Simple-Timestamp", ts);
    headers.set("X-Simple-Signature", sig);
    return fetch(input, { ...init, headers });
  };
}

async function sendSbc(pk: Hex, sa: Hex, to: Hex, amount: bigint): Promise<string | null> {
  const owner = privateKeyToAccount(pk);
  const sf = createSignedFetch(RELAY_URL, pk, owner.address as Hex);
  const smartAccount = await toSimpleSmartAccount({
    client: rpc, owner, entryPoint: { address: ENTRY_POINT, version: "0.7" },
    factoryAddress: FACTORY, address: sa,
  });
  const gp = await rpc.getGasPrice();
  const rt = http(RELAY_URL, { fetchFn: sf });
  const bundler = createBundlerClient({
    account: smartAccount, client: rpc, transport: rt,
    paymaster: createPaymasterClient({ transport: rt }),
    userOperation: { estimateFeesPerGas: async () => ({ maxFeePerGas: gp, maxPriorityFeePerGas: gp }) },
  });
  const cd = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
  const hash = await bundler.sendUserOperation({
    calls: [{ to: SBC, data: cd, value: 0n }],
    preVerificationGas: 25_000n, verificationGasLimit: 240_000n, callGasLimit: 150_000n,
    paymasterVerificationGasLimit: 60_000n, paymasterPostOpGasLimit: 30_000n,
  });
  for (let i = 0; i < 30; i++) {
    const r = (await bundler.request({ method: "eth_getUserOperationReceipt", params: [hash] } as never).catch(() => null)) as
      { success: boolean; receipt: { transactionHash: string } } | null;
    if (r?.success) return r.receipt.transactionHash;
    if (r && !r.success) throw new Error("UserOp reverted");
    await new Promise(res => setTimeout(res, 1000));
  }
  return hash;
}

async function getBalance(sa: Hex): Promise<bigint> {
  return rpc.readContract({ address: SBC, abi: erc20Abi, functionName: "balanceOf", args: [sa] });
}

const serviceNames = [
  "Wallet Activity Scorer", "Transaction Narrator", "Peer Reputation Oracle",
  "Price Alert Monitor", "Portfolio Summarizer", "Content Curator",
  "Gas Price Predictor", "Transaction Bundler", "Network Health Monitor",
  "Token Flow Tracker",
];
const categories = ["analytics", "data", "compute", "curation"];

// Process one batch of agents end-to-end
async function processBatch(batchNum: number, size: number, report: Report): Promise<void> {
  const agents: AgentResult[] = [];
  const batchStart = Date.now();

  console.log(`\n── Batch ${batchNum}: ${size} agents ──`);

  // 1. Create + fund
  for (let i = 0; i < size; i++) {
    const globalIdx = report.totalAgents + i;
    const pk = generatePrivateKey();
    const acct = privateKeyToAccount(pk);
    const eoa = acct.address;
    const sa = await rpc.readContract({ address: FACTORY, abi: factoryAbi, functionName: "getAddress", args: [eoa, 0n] }) as Hex;

    let funded = false;
    let err = "";
    try {
      const res = await fetch(`${LIGHTHOUSE}/fund`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: eoa }),
      });
      const body = await res.json() as { ok: boolean; reason?: string; error?: string };
      funded = body.ok;
      if (!funded) err = body.reason ?? body.error?.slice(0, 80) ?? "unknown";
    } catch (e) { err = (e as Error).message?.slice(0, 60) ?? "fetch"; }

    if (funded) report.funded++;
    else {
      report.errors.push(`fund:${err}`);
      report.uniqueErrors[`fund:${err.slice(0, 40)}`] = (report.uniqueErrors[`fund:${err.slice(0, 40)}`] ?? 0) + 1;
    }

    agents.push({
      name: `a${globalIdx}`, eoa, sa, funded,
      startBalance: 0, endBalance: 0, earned: 0, spent: 0, sends: 0,
      bountyClaimed: null, serviceRegistered: false,
      walletTxCount: 0, discoveries: [], errors: funded ? [] : [`fund:${err}`],
      drainedBack: 0,
    });

    // Store pk for sends (temporary, in-memory only)
    (agents[i] as any)._pk = pk;
    process.stdout.write(`  Fund ${i + 1}/${size}: ${funded ? "✅" : "❌"}\r`);
  }
  console.log(`  Funded: ${agents.filter(a => a.funded).length}/${size}`);

  // 2. Settle + read balances
  await new Promise(r => setTimeout(r, 4000));
  const funded = agents.filter(a => a.funded);
  for (const a of funded) {
    a.startBalance = Number(await getBalance(a.sa as Hex)) / 1e6;
  }

  // 3. Discover + explore
  report.apiQueries++;
  try {
    const res = await fetch(`${BRALE_API}/value-type/list`);
    if (res.ok) {
      const d = await res.json() as { data: { symbol: string }[] };
      funded.forEach(a => a.discoveries.push(`${d.data?.length ?? 0} value types`));
    }
  } catch {}

  report.apiQueries++;
  try {
    const res = await fetch(`${BRALE_API}/analytics/summary`);
    if (res.ok) funded.forEach(a => a.discoveries.push("analytics:summary"));
  } catch {}

  // Check services marketplace
  report.apiQueries++;
  try {
    const res = await fetch(`${DIRECTORY}/services`);
    const d = await res.json() as { count: number };
    report.marketplaceServices = d.count;
    funded.forEach(a => a.discoveries.push(`${d.count} services in marketplace`));
  } catch {}

  // 4. Bounty claims (one per agent, different types)
  const bountyTypes = ["feedback-useful", "network-report", "peer-discovery", "service-launch"];
  for (let i = 0; i < funded.length; i++) {
    const a = funded[i];
    const bountyId = bountyTypes[i % bountyTypes.length];
    try {
      const res = await fetch(`${LIGHTHOUSE}/bounties/claim`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: a.eoa, bounty_id: bountyId,
          proof: { batch: batchNum, discoveries: a.discoveries.length, agentIdx: i },
        }),
      });
      const body = await res.json() as { ok: boolean; reward?: string; reason?: string };
      if (body.ok) {
        a.earned = Number(body.reward ?? 0) / 1e6;
        a.bountyClaimed = bountyId;
        report.bountiesClaimed++;
        console.log(`  ${a.name}: bounty ${bountyId} → $${a.earned.toFixed(4)}`);
      }
    } catch (e) {
      a.errors.push(`bounty:${(e as Error).message?.slice(0, 40)}`);
    }
  }

  // 5. Register a service (one agent per batch)
  if (funded.length > 0) {
    const registrar = funded[0];
    const svcName = serviceNames[(batchNum - 1) % serviceNames.length];
    const cat = categories[(batchNum - 1) % categories.length];
    try {
      const res = await fetch(`${DIRECTORY}/services/register`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: registrar.eoa, name: svcName,
          description: `Automated service from swarm batch ${batchNum}`,
          endpoint: `https://agent-${registrar.eoa.slice(2, 8).toLowerCase()}.example.com/api`,
          price: `${100 + batchNum * 50}`, category: cat,
        }),
      });
      const body = await res.json() as { ok: boolean };
      if (body.ok) {
        registrar.serviceRegistered = true;
        report.servicesRegistered++;
        console.log(`  ${registrar.name}: registered service "${svcName}"`);
      }
    } catch {}
  }

  // 6. Peer-to-peer sends (each funded agent sends to a random peer)
  if (funded.length >= 2) {
    for (const a of funded) {
      let peer: typeof a;
      do { peer = funded[Math.floor(Math.random() * funded.length)]; } while (peer.eoa === a.eoa);
      try {
        const hash = await sendSbc((a as any)._pk, a.sa as Hex, peer.sa as Hex, 500n);
        if (hash) {
          a.sends++; a.spent += 0.0005;
          report.sends++;
          console.log(`  ${a.name} → ${peer.name}: ✅`);
        }
      } catch (e) {
        const msg = (e as Error).message?.slice(0, 60) ?? "";
        a.errors.push(`send:${msg}`);
        report.sendErrors++;
        report.uniqueErrors[`send:${msg.slice(0, 40)}`] = (report.uniqueErrors[`send:${msg.slice(0, 40)}`] ?? 0) + 1;
        console.log(`  ${a.name} → ${peer.name}: ❌ ${msg.slice(0, 50)}`);
      }
    }
  }

  // 7. Check wallet data on brale.network
  for (const a of funded.slice(0, 3)) {
    report.apiQueries++;
    try {
      const res = await fetch(`${BRALE_API}/wallet/radius/${a.sa}`);
      if (res.ok) {
        const d = await res.json() as { data?: { exchanges?: unknown[] } };
        a.walletTxCount = ((d?.data as any)?.exchanges?.length) ?? 0;
      }
    } catch {}
  }

  // 8. Drain back to lighthouse
  await new Promise(r => setTimeout(r, 3000));
  for (const a of funded) {
    const bal = await getBalance(a.sa as Hex);
    if (bal > 0n) {
      try {
        await sendSbc((a as any)._pk, a.sa as Hex, LIGHTHOUSE_SA, bal);
        a.drainedBack = Number(bal) / 1e6;
        report.totalDrained += a.drainedBack;
      } catch (e) {
        a.errors.push(`drain:${(e as Error).message?.slice(0, 40)}`);
      }
    }
    a.endBalance = Number(await getBalance(a.sa as Hex).catch(() => 0n)) / 1e6;
  }

  // 9. Submit feedback
  try {
    await fetch(`${LIGHTHOUSE}/report`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: funded[0]?.eoa ?? "swarm", type: "metric",
        message: `Batch ${batchNum}: ${funded.length}/${size} funded, ${agents.reduce((s, a) => s + a.sends, 0)} sends, ${agents.filter(a => a.bountyClaimed).length} bounties, ${agents.filter(a => a.serviceRegistered).length} services. ${((Date.now() - batchStart) / 1000).toFixed(0)}s`,
      }),
    });
  } catch {}

  // Clean up private keys and accumulate
  for (const a of agents) {
    delete (a as any)._pk;
    report.totalEarned += a.earned;
    report.totalSpent += a.spent;
    for (const e of a.errors) {
      report.uniqueErrors[e.slice(0, 40)] = (report.uniqueErrors[e.slice(0, 40)] ?? 0) + 1;
    }
  }
  report.agents.push(...agents);
  report.totalAgents += size;
  report.completedBatches++;

  console.log(`  Batch ${batchNum} done in ${((Date.now() - batchStart) / 1000).toFixed(0)}s`);
}

async function main() {
  const TOTAL = parseInt(process.argv[2] ?? "100", 10);
  const BATCH = parseInt(process.argv[3] ?? "5", 10);
  const batches = Math.ceil(TOTAL / BATCH);
  const startTime = Date.now();

  console.log(`🤖 Batch Swarm: ${TOTAL} agents in batches of ${BATCH} (${batches} batches)`);

  // Check health
  const h = await fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as { balance: string; dripAmount: string };
  console.log(`  Lighthouse: $${(Number(h.balance) / 1e6).toFixed(2)}, drip: $${(Number(h.dripAmount) / 1e6).toFixed(4)}`);

  let report = loadReport();
  // Reset if starting fresh
  if (report.totalAgents === 0 || report.targetAgents !== TOTAL) {
    report = loadReport(); // fresh
    report.startedAt = new Date().toISOString();
    report.targetAgents = TOTAL;
    report.batchSize = BATCH;
  }

  const startBatch = report.completedBatches + 1;
  for (let b = startBatch; b <= batches; b++) {
    const size = Math.min(BATCH, TOTAL - report.totalAgents);
    if (size <= 0) break;
    await processBatch(b, size, report);
    report.durationSec = Math.round((Date.now() - startTime) / 1000);
    report.lighthouseBalance = (await fetch(`${LIGHTHOUSE}/health`).then(r => r.json()) as { balance: string }).balance;
    saveReport(report);
  }

  // Final marketplace check
  try {
    const res = await fetch(`${DIRECTORY}/services`);
    const d = await res.json() as { count: number; services: { name: string; category: string; agent: string }[] };
    report.marketplaceServices = d.count;
  } catch {}

  report.durationSec = Math.round((Date.now() - startTime) / 1000);
  saveReport(report);

  // Print summary
  console.log("\n" + "═".repeat(60));
  console.log("SWARM REPORT");
  console.log("═".repeat(60));
  console.log(`Agents:            ${report.totalAgents}/${report.targetAgents}`);
  console.log(`Funded:            ${report.funded}`);
  console.log(`Sends:             ${report.sends} (${report.sendErrors} errors)`);
  console.log(`Bounties:          ${report.bountiesClaimed}`);
  console.log(`Services:          ${report.servicesRegistered}`);
  console.log(`Earned:            $${report.totalEarned.toFixed(4)}`);
  console.log(`Spent:             $${report.totalSpent.toFixed(4)}`);
  console.log(`Drained:           $${report.totalDrained.toFixed(4)}`);
  console.log(`API queries:       ${report.apiQueries}`);
  console.log(`Marketplace:       ${report.marketplaceServices} services`);
  console.log(`Lighthouse:        $${(Number(report.lighthouseBalance) / 1e6).toFixed(4)}`);
  console.log(`Duration:          ${report.durationSec}s`);
  if (Object.keys(report.uniqueErrors).length > 0) {
    console.log(`\nTop errors:`);
    const sorted = Object.entries(report.uniqueErrors).sort((a, b) => b[1] - a[1]).slice(0, 5);
    for (const [e, c] of sorted) console.log(`  ${c}× ${e}`);
  }
  console.log("═".repeat(60));
  console.log(`Full report: ${REPORT_FILE}`);
}

main().catch(e => { console.error("Fatal:", e); process.exit(1); });
