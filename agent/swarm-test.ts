#!/usr/bin/env npx tsx
/**
 * Swarm Test Harness
 *
 * Spawns N agents that self-onboard, then sends $0.01 SBC to random peers.
 * Progressive runs: 100 → 500 → 10,000 agents.
 *
 * Usage:
 *   npx tsx agent/swarm-test.ts [count=100] [rounds=1]
 *
 * Each agent:
 * 1. Generates a key
 * 2. Calls lighthouse /fund to get $0.11 SBC
 * 3. Sends $0.01 SBC to a random peer
 * 4. Reports success or failure
 */
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  http,
  parseAbi,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const RELAY_URL = "https://simple-relay.brale-net.workers.dev/rpc/radius";
const LIGHTHOUSE_URL = "https://simple-lighthouse.brale-net.workers.dev";
const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;
const SEND_AMOUNT = 10000n; // $0.01 SBC (6 decimals)

const factoryAbi = parseAbi([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

interface Agent {
  id: number;
  privateKey: Hex;
  eoa: Hex;
  radius: Hex;
  funded: boolean;
  sendSuccess: boolean;
  error?: string;
}

interface SwarmResult {
  total: number;
  funded: number;
  sendSuccess: number;
  sendFailed: number;
  errors: { agent: number; phase: string; error: string }[];
  durationMs: number;
}

/** Concurrency limiter */
async function pLimit<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let idx = 0;

  async function worker() {
    while (idx < tasks.length) {
      const i = idx++;
      results[i] = await tasks[i]();
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  return results;
}

async function onboardAgent(id: number, client: ReturnType<typeof createPublicClient>): Promise<Agent> {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const eoa = account.address;

  // Derive SA
  const radius = (await client.readContract({
    address: FACTORY,
    abi: factoryAbi,
    functionName: "getAddress",
    args: [eoa, 0n],
  })) as Hex;

  // Fund
  let funded = false;
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/fund`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: eoa }),
    });
    const body = (await res.json()) as { ok: boolean; reason?: string };
    funded = body.ok || body.reason === "already_funded";
  } catch (e) {
    return { id, privateKey, eoa, radius, funded: false, sendSuccess: false, error: `fund: ${(e as Error).message}` };
  }

  return { id, privateKey, eoa, radius, funded, sendSuccess: false };
}

async function sendToPeer(agent: Agent, peer: Agent): Promise<Agent> {
  if (!agent.funded) {
    return { ...agent, error: "not funded, skipping send" };
  }

  try {
    const { toSimpleSmartAccount } = await import("permissionless/accounts");
    const { createBundlerClient, createPaymasterClient } = await import("viem/account-abstraction");

    const owner = privateKeyToAccount(agent.privateKey);
    const client = createPublicClient({ transport: http(RADIUS_RPC) });

    const smartAccount = await toSimpleSmartAccount({
      client,
      owner,
      entryPoint: { address: ENTRY_POINT, version: "0.7" },
      factoryAddress: FACTORY,
      address: agent.radius,
    });

    const gasPrice = await client.getGasPrice();
    const paymaster = createPaymasterClient({ transport: http(RELAY_URL) });
    const bundler = createBundlerClient({
      account: smartAccount,
      client,
      transport: http(RELAY_URL),
      paymaster,
      userOperation: {
        estimateFeesPerGas: async () => ({
          maxFeePerGas: gasPrice,
          maxPriorityFeePerGas: gasPrice,
        }),
      },
    });

    const callData = encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [peer.radius, SEND_AMOUNT],
    });

    const userOpHash = await bundler.sendUserOperation({
      calls: [{ to: SBC, data: callData, value: 0n }],
    });

    // Wait for receipt (up to 30s)
    for (let i = 0; i < 30; i++) {
      const r = (await bundler
        .request({ method: "eth_getUserOperationReceipt", params: [userOpHash] } as never)
        .catch(() => null)) as { success: boolean } | null;
      if (r?.success) return { ...agent, sendSuccess: true };
      if (r && !r.success) return { ...agent, error: "UserOp reverted" };
      await new Promise((res) => setTimeout(res, 1000));
    }

    return { ...agent, sendSuccess: false, error: "receipt timeout" };
  } catch (e) {
    return { ...agent, sendSuccess: false, error: `send: ${(e as Error).message?.slice(0, 120)}` };
  }
}

function reportToLighthouse(agents: Agent[], result: SwarmResult) {
  const report = {
    agent: "swarm-test",
    type: "metric" as const,
    message: `Swarm test: ${result.total} agents, ${result.funded} funded, ${result.sendSuccess} sends OK, ${result.sendFailed} failed, ${result.durationMs}ms`,
    context: {
      total: result.total,
      funded: result.funded,
      sendSuccess: result.sendSuccess,
      sendFailed: result.sendFailed,
      durationMs: result.durationMs,
      errorSample: result.errors.slice(0, 10),
    },
  };

  fetch(`${LIGHTHOUSE_URL}/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(report),
  }).catch(() => {});

  return report;
}

async function runSwarm(count: number, rounds: number): Promise<SwarmResult> {
  const startTime = Date.now();
  console.log(`\n🐝 Swarm Test: ${count} agents, ${rounds} round(s)\n`);

  const client = createPublicClient({ transport: http(RADIUS_RPC) });

  // Phase 1: Onboard all agents (concurrency-limited)
  console.log(`📡 Phase 1: Onboarding ${count} agents...`);
  const onboardTasks = Array.from({ length: count }, (_, i) => () => onboardAgent(i, client));
  const agents = await pLimit(onboardTasks, 20); // 20 concurrent

  const funded = agents.filter((a) => a.funded).length;
  console.log(`   ✅ ${funded}/${count} funded`);

  // Phase 2: Each agent sends to a random peer
  console.log(`📤 Phase 2: Peer-to-peer sends (${rounds} round(s))...`);
  let totalSendSuccess = 0;
  let totalSendFailed = 0;
  const errors: { agent: number; phase: string; error: string }[] = [];

  for (let round = 0; round < rounds; round++) {
    if (rounds > 1) console.log(`   Round ${round + 1}/${rounds}`);

    const fundedAgents = agents.filter((a) => a.funded);
    if (fundedAgents.length < 2) {
      console.warn("   ⚠️  Not enough funded agents for sends");
      break;
    }

    const sendTasks = fundedAgents.map((agent) => () => {
      // Pick random peer (not self)
      let peer: Agent;
      do {
        peer = fundedAgents[Math.floor(Math.random() * fundedAgents.length)];
      } while (peer.id === agent.id && fundedAgents.length > 1);
      return sendToPeer(agent, peer);
    });

    const results = await pLimit(sendTasks, 10); // 10 concurrent sends
    for (const r of results) {
      if (r.sendSuccess) totalSendSuccess++;
      else {
        totalSendFailed++;
        if (r.error) errors.push({ agent: r.id, phase: "send", error: r.error });
      }
    }
  }

  const durationMs = Date.now() - startTime;

  // Also collect onboard errors
  for (const a of agents) {
    if (a.error && !a.funded) {
      errors.push({ agent: a.id, phase: "onboard", error: a.error });
    }
  }

  const result: SwarmResult = {
    total: count,
    funded,
    sendSuccess: totalSendSuccess,
    sendFailed: totalSendFailed,
    errors,
    durationMs,
  };

  // Print summary
  console.log("\n" + "─".repeat(60));
  console.log("SWARM TEST RESULTS");
  console.log("─".repeat(60));
  console.log(`Agents:       ${result.total}`);
  console.log(`Funded:       ${result.funded} (${((result.funded / result.total) * 100).toFixed(1)}%)`);
  console.log(`Sends OK:     ${result.sendSuccess}`);
  console.log(`Sends Failed: ${result.sendFailed}`);
  console.log(`Duration:     ${(result.durationMs / 1000).toFixed(1)}s`);
  if (errors.length > 0) {
    console.log(`\nErrors (first 10):`);
    for (const e of errors.slice(0, 10)) {
      console.log(`  Agent #${e.agent} [${e.phase}]: ${e.error}`);
    }
  }
  console.log("─".repeat(60));

  // Report to lighthouse
  const report = reportToLighthouse(agents, result);
  console.log("\n📊 Report sent to lighthouse");

  return result;
}

// ── Main ──
const count = parseInt(process.argv[2] ?? "100", 10);
const rounds = parseInt(process.argv[3] ?? "1", 10);

runSwarm(count, rounds)
  .then((result) => {
    // Exit with failure if less than 80% of agents were funded
    if (result.funded < result.total * 0.8) {
      console.error("\n❌ FAIL: Less than 80% of agents funded");
      process.exit(1);
    }
    // Exit with failure if less than 70% of sends succeeded
    const totalSends = result.sendSuccess + result.sendFailed;
    if (totalSends > 0 && result.sendSuccess < totalSends * 0.7) {
      console.error("\n❌ FAIL: Less than 70% of sends succeeded");
      process.exit(1);
    }
    console.log("\n✅ PASS");
  })
  .catch((e) => {
    console.error("Fatal:", e);
    process.exit(1);
  });
