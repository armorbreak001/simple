#!/usr/bin/env npx tsx
/**
 * Economic Swarm — agents that earn, spend, discover, and drain.
 *
 * Usage: npx tsx agent/swarm-economy.ts [count]   (default 5)
 *
 * Each agent:
 * 1. Self-onboard → funded $0.01 via lighthouse
 * 2. Discover: pricing.md, bounties, peers, brale.network data
 * 3. Earn: claim bounties for useful work
 * 4. Spend: peer sends, brale.network x402 queries
 * 5. Drain: send remaining balance back to lighthouse funder
 * 6. Report: feedback on the whole experience
 */
import {
  createPublicClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  http,
  parseAbi,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { toSimpleSmartAccount } from "permissionless/accounts";
import {
  createBundlerClient,
  createPaymasterClient,
} from "viem/account-abstraction";
import { writeFileSync, mkdirSync } from "node:fs";

// ── Constants ──

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const RELAY_URL =
  "https://simple-relay.brale-net.workers.dev/rpc/radius";
const LIGHTHOUSE = "https://simple-lighthouse.brale-net.workers.dev";
const DIRECTORY = "https://simple-directory.brale-net.workers.dev";
const BRALE_API = "https://brale.network/api";
const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT =
  "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const FACTORY =
  "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;
const LIGHTHOUSE_FUNDER_SA =
  "0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1" as const;

const factoryAbi = parseAbi([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

const radius = defineChain({
  id: 723487,
  name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: [RADIUS_RPC] } },
});

// ── Concurrency limiter ──

function pLimit(concurrency: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        active++;
        fn()
          .then(resolve)
          .catch(reject)
          .finally(() => {
            active--;
            if (queue.length > 0) queue.shift()!();
          });
      };
      if (active < concurrency) run();
      else queue.push(run);
    });
}

// ── Types ──

interface Agent {
  id: number;
  name: string;
  privateKey: Hex;
  eoa: Hex;
  sa: Hex;
  funded: boolean;
  balance: bigint; // micro-units (6 decimals)
  earned: bigint;
  spent: bigint;
  sends: number;
  discoveries: string[];
  errors: string[];
  feedback: string[];
}

// ── Helpers ──

function fmt(microUnits: bigint): string {
  return `$${(Number(microUnits) / 1e6).toFixed(4)}`;
}

function createSignedFetch(
  relayUrl: string,
  privateKey: Hex,
  saAddress: Hex,
): typeof fetch {
  return async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const account = privateKeyToAccount(privateKey);
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;
    if (!url.startsWith(relayUrl)) return fetch(input, init);
    const timestamp = Date.now().toString();
    const pathname = new URL(url).pathname;
    const bodyStr = typeof init?.body === "string" ? init.body : null;
    let bodyHash = "empty";
    if (bodyStr) {
      const encoded = new TextEncoder().encode(bodyStr);
      const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
      bodyHash = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    const message = `simple:${timestamp}:${pathname}:${bodyHash}`;
    const signature = await account.signMessage({ message });
    const headers = new Headers(init?.headers);
    headers.set("X-Simple-Address", saAddress);
    headers.set("X-Simple-Timestamp", timestamp);
    headers.set("X-Simple-Signature", signature);
    return fetch(input, { ...init, headers });
  };
}

async function getSaBalance(sa: Hex): Promise<bigint> {
  const client = createPublicClient({ chain: radius, transport: http(RADIUS_RPC) });
  return client.readContract({
    address: SBC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [sa],
  });
}

async function sendSbc(
  agent: Agent,
  to: Hex,
  amount: bigint,
): Promise<string | null> {
  const owner = privateKeyToAccount(agent.privateKey);
  const signedFetch = createSignedFetch(RELAY_URL, agent.privateKey, agent.sa);
  const client = createPublicClient({ chain: radius, transport: http(RADIUS_RPC) });
  const smartAccount = await toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: ENTRY_POINT, version: "0.7" },
    factoryAddress: FACTORY,
    address: agent.sa,
  });
  const gasPrice = await client.getGasPrice();
  const relayTransport = http(RELAY_URL, { fetchFn: signedFetch });
  const bundler = createBundlerClient({
    account: smartAccount,
    client,
    transport: relayTransport,
    paymaster: createPaymasterClient({ transport: relayTransport }),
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
    args: [to, amount],
  });

  const userOpHash = await bundler.sendUserOperation({
    calls: [{ to: SBC, data: callData, value: 0n }],
    preVerificationGas: 25_000n,
    verificationGasLimit: 240_000n,
    callGasLimit: 150_000n,
    paymasterVerificationGasLimit: 60_000n,
    paymasterPostOpGasLimit: 30_000n,
  });

  for (let i = 0; i < 30; i++) {
    const r = (await bundler
      .request({
        method: "eth_getUserOperationReceipt",
        params: [userOpHash],
      } as never)
      .catch(() => null)) as {
      success: boolean;
      receipt: { transactionHash: string };
    } | null;
    if (r?.success) return r.receipt.transactionHash;
    if (r && !r.success) throw new Error("UserOp reverted");
    await new Promise((res) => setTimeout(res, 1000));
  }
  return userOpHash; // submitted but receipt timed out
}

// ── Main ──

async function run() {
  const NUM = parseInt(process.argv[2] ?? "5", 10);
  const startTime = Date.now();
  const limit = pLimit(10); // general concurrency
  const fundLimit = pLimit(1); // serialize lighthouse funding (nonce contention)

  console.log(`\n🏦 Economic Swarm: ${NUM} agents\n`);

  // Check lighthouse health first
  const health = await fetch(`${LIGHTHOUSE}/health`).then((r) => r.json()) as {
    ok: boolean; balance: string; dripAmount: string;
  };
  const lighthouseBalance = BigInt(health.balance);
  const dripAmount = BigInt(health.dripAmount);
  const needed = dripAmount * BigInt(NUM);
  console.log(
    `  Lighthouse: ${fmt(lighthouseBalance)} available, ${fmt(needed)} needed for ${NUM} agents`,
  );
  if (lighthouseBalance < needed) {
    console.log(`  ⚠️ Not enough — only ${Number(lighthouseBalance / dripAmount)} agents possible`);
  }

  // ── Phase 1: Onboard (concurrent) ──
  console.log(`\n📡 Phase 1: Self-onboarding ${NUM} agents (10 concurrent)...\n`);

  const client = createPublicClient({ chain: radius, transport: http(RADIUS_RPC) });
  const agents: Agent[] = [];
  let fundedCount = 0;
  let failedCount = 0;

  const fundResults = await Promise.all(
    Array.from({ length: NUM }, (_, i) =>
      fundLimit(async () => {
        const privateKey = generatePrivateKey();
        const account = privateKeyToAccount(privateKey);
        const eoa = account.address;
        const sa = (await client.readContract({
          address: FACTORY,
          abi: factoryAbi,
          functionName: "getAddress",
          args: [eoa, 0n],
        })) as Hex;

        let funded = false;
        let fundError = "";
        try {
          const res = await fetch(`${LIGHTHOUSE}/fund`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ address: eoa }),
          });
          const body = (await res.json()) as { ok: boolean; reason?: string; error?: string };
          funded = body.ok;
          if (!funded) fundError = body.reason ?? body.error ?? "unknown";
        } catch (e) {
          fundError = (e as Error).message?.slice(0, 60) ?? "fetch error";
        }

        if (funded) fundedCount++;
        else {
          failedCount++;
          if (failedCount <= 3) console.log(`  ⚠️ agent-${i}: ${fundError}`);
        }

        // Progress every 10 agents
        if ((fundedCount + failedCount) % 10 === 0) {
          process.stdout.write(
            `  ${fundedCount + failedCount}/${NUM} (${fundedCount} ✅ ${failedCount} ❌)\r`,
          );
        }

        return {
          id: i,
          name: `agent-${i}`,
          privateKey,
          eoa,
          sa,
          funded,
          balance: 0n,
          earned: 0n,
          spent: 0n,
          sends: 0,
          discoveries: [],
          errors: funded ? [] : [`fund: ${fundError}`],
          feedback: [],
        } satisfies Agent;
      }),
    ),
  );

  agents.push(...fundResults.sort((a, b) => a.id - b.id));
  console.log(`\n  Done: ${fundedCount} ✅  ${failedCount} ❌`);

  // Save creds
  mkdirSync("agent/.swarm-creds", { recursive: true });
  for (const a of agents) {
    writeFileSync(
      `agent/.swarm-creds/${a.name}.json`,
      JSON.stringify({ privateKey: a.privateKey, eoa: a.eoa, sa: a.sa }, null, 2),
    );
  }

  // Wait for balances to settle
  console.log("\n⏳ Settling (8s)...");
  await new Promise((r) => setTimeout(r, 8000));

  // Read balances (concurrent)
  const funded = agents.filter((a) => a.funded);
  await Promise.all(
    funded.map((a) =>
      limit(async () => {
        a.balance = await getSaBalance(a.sa);
      }),
    ),
  );
  const totalStart = funded.reduce((s, a) => s + a.balance, 0n);
  console.log(
    `\n💰 Starting: ${funded.length} agents with ${fmt(totalStart)} total SBC`,
  );

  // ── Phase 2: Discovery ──
  console.log("\n🔍 Phase 2: Discovery...\n");

  const disc: string[] = [];

  // Pricing.md
  try {
    const res = await fetch(`${BRALE_API}/capabilities`);
    if (res.ok) {
      const data = (await res.json()) as { endpoints: { path: string; pricing?: { price: string } }[] };
      const paid = data.endpoints?.filter((e) => e.pricing).length ?? 0;
      const free = (data.endpoints?.length ?? 0) - paid;
      disc.push(`brale.network: ${free} free + ${paid} paid endpoints`);
      console.log(`  📋 brale.network: ${free} free + ${paid} paid endpoints`);
    }
  } catch {}

  // Bounties
  let bounties: { id: string; description: string; reward: string }[] = [];
  try {
    const res = await fetch(`${LIGHTHOUSE}/bounties`);
    const body = (await res.json()) as { bounties: typeof bounties };
    bounties = body.bounties ?? [];
    for (const b of bounties) {
      disc.push(`bounty:${b.id} → ${fmt(BigInt(b.reward))}`);
      console.log(`  🎯 ${b.id}: ${b.description} → ${fmt(BigInt(b.reward))}`);
    }
  } catch {}

  // Peers
  try {
    const res = await fetch(`${DIRECTORY}/peers`);
    const body = (await res.json()) as { count: number };
    disc.push(`${body.count} registered peers`);
    console.log(`  👥 ${body.count} registered peers`);
  } catch (e) {
    console.log(`  👥 ⚠️ ${(e as Error).message?.slice(0, 60)}`);
  }

  // Value types
  try {
    const res = await fetch(`${BRALE_API}/value-type/list`);
    const data = (await res.json()) as { data: { symbol: string }[] };
    const symbols = data.data?.map((v) => v.symbol) ?? [];
    disc.push(`${symbols.length} value types: ${symbols.join(", ")}`);
    console.log(`  💎 ${symbols.length} value types: ${symbols.slice(0, 8).join(", ")}...`);
  } catch {}

  // Network analytics
  try {
    const res = await fetch(`${BRALE_API}/analytics/summary`);
    if (res.ok) {
      const data = await res.json() as Record<string, unknown>;
      disc.push(`network: ${JSON.stringify(data).slice(0, 100)}`);
      console.log(`  📊 Network analytics available`);
    }
  } catch {}

  for (const a of agents) a.discoveries.push(...disc);

  // ── Phase 3: Earn — claim bounties (concurrent, 5 at a time) ──
  console.log("\n💎 Phase 3: Claiming bounties...\n");
  const earners = funded.slice(0, Math.min(funded.length, 50)); // first 50 try bounties
  const bountyLimit = pLimit(5);
  let bountiesClaimed = 0;

  // Distribute bounty types across agents
  const bountyTypes = bounties.map((b) => b.id);
  await Promise.all(
    earners.map((agent, i) =>
      bountyLimit(async () => {
        const bountyId = bountyTypes[i % bountyTypes.length];
        try {
          const res = await fetch(`${LIGHTHOUSE}/bounties/claim`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              agent: agent.eoa,
              bounty_id: bountyId,
              proof: {
                type: "swarm-report",
                agentId: agent.id,
                discoveries: agent.discoveries.length,
                swarmSize: NUM,
                timestamp: new Date().toISOString(),
              },
            }),
          });
          const body = (await res.json()) as {
            ok: boolean; reward?: string; txHash?: string; reason?: string;
          };
          if (body.ok) {
            const reward = BigInt(body.reward ?? "0");
            agent.earned += reward;
            bountiesClaimed++;
            if (bountiesClaimed % 10 === 0 || bountiesClaimed <= 5) {
              console.log(
                `  ${agent.name}: ✅ ${bountyId} → ${fmt(reward)} tx:${body.txHash?.slice(0, 14)}...`,
              );
            }
          }
        } catch (e) {
          agent.errors.push(`bounty: ${(e as Error).message?.slice(0, 60)}`);
        }
      }),
    ),
  );
  console.log(`  Total bounties claimed: ${bountiesClaimed}`);

  // Wait for bounty rewards to settle
  if (bountiesClaimed > 0) {
    console.log("  ⏳ Settling bounty rewards (5s)...");
    await new Promise((r) => setTimeout(r, 5000));
    await Promise.all(
      earners.map((a) =>
        limit(async () => {
          a.balance = await getSaBalance(a.sa);
        }),
      ),
    );
  }

  // ── Phase 4: Spend — peer-to-peer sends (multiple rounds) ──
  console.log("\n📤 Phase 4: Peer-to-peer sends...\n");

  const sendLimit = pLimit(5); // 5 concurrent sends
  let totalSends = 0;
  let totalSendErrors = 0;
  const SEND_AMOUNT = 500n; // $0.0005 per send — small to allow many rounds
  const MIN_BALANCE_TO_SEND = 1500n; // need at least $0.0015 to send ($0.0005 + buffer for drain)
  const ROUNDS = 3;

  for (let round = 1; round <= ROUNDS; round++) {
    // Refresh balances
    await Promise.all(
      funded.map((a) =>
        limit(async () => {
          a.balance = await getSaBalance(a.sa);
        }),
      ),
    );

    const senders = funded.filter((a) => a.balance >= MIN_BALANCE_TO_SEND);
    if (senders.length < 2) {
      console.log(`  Round ${round}: ${senders.length} agents have enough — skipping`);
      break;
    }

    console.log(
      `  Round ${round}/${ROUNDS}: ${senders.length} senders, ${fmt(SEND_AMOUNT)}/send`,
    );

    const roundResults = await Promise.all(
      senders.map((agent) =>
        sendLimit(async () => {
          // Pick random peer
          let peer: Agent;
          do {
            peer = funded[Math.floor(Math.random() * funded.length)];
          } while (peer.id === agent.id);

          try {
            const hash = await sendSbc(agent, peer.sa, SEND_AMOUNT);
            if (hash) {
              agent.spent += SEND_AMOUNT;
              agent.sends++;
              totalSends++;
              return { agent: agent.name, peer: peer.name, ok: true };
            }
            return { agent: agent.name, peer: peer.name, ok: false };
          } catch (e) {
            agent.errors.push(`send: ${(e as Error).message?.slice(0, 60)}`);
            totalSendErrors++;
            return { agent: agent.name, peer: peer.name, ok: false };
          }
        }),
      ),
    );

    const successes = roundResults.filter((r) => r.ok).length;
    const failures = roundResults.length - successes;
    console.log(`    ${successes} ✅  ${failures} ❌`);
    // Show first unique errors
    const roundErrors = funded.flatMap((a) => a.errors).filter((e) => e.startsWith("send:"));
    const uniqueErrors = [...new Set(roundErrors)].slice(0, 3);
    if (uniqueErrors.length > 0) {
      for (const e of uniqueErrors) console.log(`    ⚠️ ${e.slice(0, 120)}`);
    }

    // Brief pause between rounds
    if (round < ROUNDS) await new Promise((r) => setTimeout(r, 2000));
  }

  console.log(`  Total sends: ${totalSends}, errors: ${totalSendErrors}`);

  // ── Phase 5: brale.network exploration ──
  console.log("\n🔎 Phase 5: Exploring brale.network...\n");

  // Sample agents check various free endpoints
  const explorers = funded.slice(0, 20);
  let queriesTotal = 0;

  // Check own wallet pages
  const walletLimit = pLimit(5);
  const walletResults = await Promise.all(
    explorers.map((agent) =>
      walletLimit(async () => {
        try {
          const res = await fetch(`${BRALE_API}/wallet/radius/${agent.sa}`);
          queriesTotal++;
          if (res.status === 200) {
            const data = (await res.json()) as { data?: { exchanges?: unknown[] } };
            const txCount = ((data?.data as { exchanges?: unknown[] })?.exchanges?.length) ?? 0;
            agent.discoveries.push(`wallet:${txCount} txs`);
            return { agent: agent.name, txCount, status: 200 };
          }
          return { agent: agent.name, txCount: 0, status: res.status };
        } catch (e) {
          agent.errors.push(`brale: ${(e as Error).message?.slice(0, 60)}`);
          return { agent: agent.name, txCount: 0, status: 0 };
        }
      }),
    ),
  );

  const found = walletResults.filter((r) => r.status === 200);
  console.log(
    `  Wallet lookups: ${found.length}/${explorers.length} found, ${queriesTotal} queries`,
  );

  // Check analytics endpoints
  const analyticsEndpoints = [
    "/analytics/summary",
    "/analytics/top-wallets?limit=5",
    "/analytics/volume?period=24h",
    "/value-type/SBC",
    "/transfer-type/list",
  ];
  for (const endpoint of analyticsEndpoints) {
    try {
      const res = await fetch(`${BRALE_API}${endpoint}`);
      queriesTotal++;
      if (res.ok) {
        const data = await res.json();
        const preview = JSON.stringify(data).slice(0, 80);
        console.log(`  📊 ${endpoint}: ${preview}...`);
        funded.forEach((a) => a.discoveries.push(`analytics:${endpoint}`));
      }
    } catch {}
  }
  console.log(`  Total API queries: ${queriesTotal}`);

  // ── Phase 6: Drain — send remaining balances back to lighthouse ──
  console.log("\n🔄 Phase 6: Drain balances back to lighthouse...\n");

  // Refresh all balances
  await Promise.all(
    funded.map((a) =>
      limit(async () => {
        a.balance = await getSaBalance(a.sa);
      }),
    ),
  );

  const drainable = funded.filter((a) => a.balance > 0n);
  const totalBeforeDrain = drainable.reduce((s, a) => s + a.balance, 0n);
  console.log(
    `  ${drainable.length} agents with ${fmt(totalBeforeDrain)} to drain`,
  );

  // Derive lighthouse funder's SA for the drain target
  const drainTarget = LIGHTHOUSE_FUNDER_SA as Hex;
  const drainLimit = pLimit(5);
  let drained = 0;
  let drainedAmount = 0n;
  let drainErrors = 0;

  await Promise.all(
    drainable.map((agent) =>
      drainLimit(async () => {
        try {
          const hash = await sendSbc(agent, drainTarget, agent.balance);
          if (hash) {
            drainedAmount += agent.balance;
            agent.spent += agent.balance;
            agent.balance = 0n;
            drained++;
            if (drained % 10 === 0 || drained <= 5) {
              process.stdout.write(
                `  ${drained}/${drainable.length} drained (${fmt(drainedAmount)} returned)\r`,
              );
            }
          }
        } catch (e) {
          agent.errors.push(`drain: ${(e as Error).message?.slice(0, 60)}`);
          drainErrors++;
        }
      }),
    ),
  );

  console.log(
    `\n  Drained: ${drained}/${drainable.length} agents, ${fmt(drainedAmount)} returned`,
  );
  if (drainErrors > 0) {
    console.log(`  Drain errors: ${drainErrors}`);
    const drainErrs = agents.flatMap((a) => a.errors).filter((e) => e.startsWith("drain:"));
    const unique = [...new Set(drainErrs)].slice(0, 3);
    for (const e of unique) console.log(`    ⚠️ ${e.slice(0, 120)}`);
  }

  // ── Phase 7: Feedback ──
  console.log("\n📊 Phase 7: Feedback...\n");

  // Gather unique errors
  const allErrors = agents.flatMap((a) => a.errors);
  const errorCounts = new Map<string, number>();
  for (const e of allErrors) {
    const key = e.slice(0, 80);
    errorCounts.set(key, (errorCounts.get(key) ?? 0) + 1);
  }

  // Generate per-agent feedback from their experiences
  const feedbackBatch: { agent: string; type: string; message: string; context?: Record<string, unknown> }[] = [];

  // Metrics
  feedbackBatch.push({
    agent: funded[0]?.eoa ?? "swarm",
    type: "metric",
    message: `Swarm ${NUM} agents: ${fundedCount} funded, ${totalSends} sends, ${bountiesClaimed} bounties, ${fmt(drainedAmount)} drained. Duration ${((Date.now() - startTime) / 1000).toFixed(0)}s`,
    context: {
      agents: NUM,
      funded: fundedCount,
      sends: totalSends,
      sendErrors: totalSendErrors,
      bountiesClaimed,
      drainedAmount: drainedAmount.toString(),
      drained,
      drainErrors,
      queries: queriesTotal,
      discoveries: agents.flatMap((a) => a.discoveries).length,
      errors: allErrors.length,
      duration: ((Date.now() - startTime) / 1000).toFixed(0),
    },
  });

  // Top error patterns
  if (errorCounts.size > 0) {
    const topErrors = [...errorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    feedbackBatch.push({
      agent: funded[1]?.eoa ?? "swarm",
      type: "error",
      message: `Top ${topErrors.length} errors: ${topErrors.map(([e, c]) => `"${e}" (×${c})`).join("; ")}`,
    });
  }

  // Improvement suggestions based on what agents experienced
  const suggestions = [
    "Agents draining balances back is wasteful — each drain is a UserOp the paymaster sponsors for free. Better: let agents spend on useful services or accumulate for future use.",
    `With ${NUM} agents, sequential funding took too long. The lighthouse should support batch funding: POST /fund/batch with [{address}...] to do one UserOp with multicall.`,
    "Peer sends just circulate money — agents need external paid services to actually create economic value. Each agent should be able to register as a Radius API provider via radius-sdk.",
    "brale.network free tier covers everything agents need right now. When x402 paid endpoints return 402, agents should auto-pay with radius-sdk createRadiusFetch.",
    `Bounty dedup is per-agent per-bounty-type, so only ${Math.min(earners.length, bounties.length * earners.length)} total claims possible across ${earners.length} earners × ${bounties.length} bounties. Consider time-limited bounties that reset daily.`,
    "Agent discovery needs a service marketplace: POST /services/register and GET /services — agents publish what they offer (data, computation, curation) and others buy it with SBC.",
    `Swarm of ${NUM} used ${fmt(needed)} in drips + ${fmt(BigInt(bountiesClaimed) * 2000n)} in bounties. The lighthouse should track ROI: how much feedback value came per SBC spent.`,
    "Drain phase proves circular economy: agents get funded, do work, return funds. Missing piece: agents keeping some SBC for ongoing autonomous operation between swarm runs.",
  ];

  for (let i = 0; i < suggestions.length; i++) {
    const a = funded[i % funded.length];
    feedbackBatch.push({
      agent: a?.eoa ?? "swarm",
      type: "suggestion",
      message: suggestions[i],
    });
  }

  // Submit all feedback
  const fbLimit = pLimit(5);
  let fbSubmitted = 0;
  await Promise.all(
    feedbackBatch.map((fb) =>
      fbLimit(async () => {
        try {
          const res = await fetch(`${LIGHTHOUSE}/report`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(fb),
          });
          const body = (await res.json()) as { ok: boolean; id: string };
          if (body.ok) fbSubmitted++;
        } catch {}
      }),
    ),
  );
  console.log(`  Submitted ${fbSubmitted}/${feedbackBatch.length} reports`);

  // Show top suggestions
  console.log("\n  💡 Key suggestions:");
  for (const s of suggestions.slice(0, 4)) {
    console.log(`    • ${s.slice(0, 120)}...`);
  }

  // ── Final balances ──
  console.log("\n💰 Final state:\n");
  await Promise.all(
    funded.map((a) =>
      limit(async () => {
        a.balance = await getSaBalance(a.sa);
      }),
    ),
  );
  const totalRemaining = funded.reduce((s, a) => s + a.balance, 0n);
  const nonZero = funded.filter((a) => a.balance > 0n);
  console.log(`  Agents at zero:    ${funded.length - nonZero.length}/${funded.length}`);
  console.log(`  Remaining in swarm: ${fmt(totalRemaining)}`);
  if (nonZero.length > 0 && nonZero.length <= 10) {
    for (const a of nonZero) {
      console.log(`    ${a.name}: ${fmt(a.balance)}`);
    }
  } else if (nonZero.length > 10) {
    console.log(`    (${nonZero.length} agents still have balance)`);
  }

  // Check lighthouse post-drain balance
  const postHealth = await fetch(`${LIGHTHOUSE}/health`).then((r) => r.json()) as {
    balance: string;
  };
  console.log(`  Lighthouse balance: ${fmt(BigInt(postHealth.balance))}`);

  // ── Summary ──
  const totalEarned = agents.reduce((s, a) => s + a.earned, 0n);
  const totalSpent = agents.reduce((s, a) => s + a.spent, 0n);
  const totalErrors = agents.flatMap((a) => a.errors).length;
  const totalDiscoveries = agents.flatMap((a) => a.discoveries).length;

  console.log("\n" + "─".repeat(60));
  console.log("ECONOMIC SWARM RESULTS");
  console.log("─".repeat(60));
  console.log(`Agents:            ${NUM}`);
  console.log(`Funded:            ${fundedCount}`);
  console.log(`Sends:             ${totalSends} (${totalSendErrors} errors)`);
  console.log(`Bounties claimed:  ${bountiesClaimed}`);
  console.log(`Earned:            ${fmt(totalEarned)}`);
  console.log(`Spent (sends):     ${fmt(totalSpent)}`);
  console.log(`Drained:           ${fmt(drainedAmount)} → lighthouse`);
  console.log(`Remaining:         ${fmt(totalRemaining)}`);
  console.log(`API queries:       ${queriesTotal}`);
  console.log(`Discoveries:       ${totalDiscoveries}`);
  console.log(`Errors:            ${totalErrors}`);
  console.log(`Feedback:          ${fbSubmitted} reports`);
  console.log(`Duration:          ${((Date.now() - startTime) / 1000).toFixed(0)}s`);
  console.log("─".repeat(60));
}

run().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
