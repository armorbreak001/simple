#!/usr/bin/env npx tsx
/**
 * Economic Swarm — agents that earn, spend, and discover.
 *
 * Each agent:
 * 1. Self-onboard → funded $0.01
 * 2. Discover: check pricing.md, bounties, peer list
 * 3. Spend: query brale.network for tx/wallet data
 * 4. Earn: claim bounties by providing useful data
 * 5. Send: pay peers for being interesting
 * 6. Report: feedback on the whole experience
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
import { toSimpleSmartAccount } from "permissionless/accounts";
import { createBundlerClient, createPaymasterClient } from "viem/account-abstraction";
import { writeFileSync, mkdirSync } from "node:fs";

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const RELAY_URL = "https://simple-relay.brale-net.workers.dev/rpc/radius";
const LIGHTHOUSE = "https://simple-lighthouse.brale-net.workers.dev";
const DIRECTORY = "https://simple-directory.brale-net.workers.dev";
const BRALE_API = "https://brale.network/api";
const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;

const factoryAbi = parseAbi(["function getAddress(address owner, uint256 salt) view returns (address)"]);
const radius = { id: 723487, name: "Radius", nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 }, rpcUrls: { default: { http: [RADIUS_RPC] } } };

interface Agent {
  id: number; name: string; privateKey: Hex; eoa: Hex; radius: Hex;
  funded: boolean; balance: number; earned: number; spent: number;
  discoveries: string[]; errors: string[];
}

function createSignedFetch(relayUrl: string, privateKey: Hex, saAddress: Hex): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const account = privateKeyToAccount(privateKey);
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if (!url.startsWith(relayUrl)) return fetch(input, init);
    const timestamp = Date.now().toString();
    const pathname = new URL(url).pathname;
    const bodyStr = typeof init?.body === "string" ? init.body : null;
    let bodyHash = "empty";
    if (bodyStr) {
      const encoded = new TextEncoder().encode(bodyStr);
      const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
      bodyHash = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("");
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

async function getBalance(eoa: string): Promise<number> {
  try {
    const res = await fetch(`${LIGHTHOUSE}/balance/${eoa}`);
    const body = (await res.json()) as { ok: boolean; balances: { total: string } };
    return body.ok ? Number(body.balances.total) / 1e6 : 0;
  } catch { return 0; }
}

async function run() {
  const NUM = parseInt(process.argv[2] ?? "5", 10);
  const client = createPublicClient({ chain: radius as never, transport: http(RADIUS_RPC) });
  const startTime = Date.now();

  console.log(`\n🏦 Economic Swarm: ${NUM} agents\n`);

  // ── Phase 1: Onboard ──
  console.log("📡 Phase 1: Self-onboarding...\n");
  const agents: Agent[] = [];
  for (let i = 0; i < NUM; i++) {
    const privateKey = generatePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const eoa = account.address;
    const sa = (await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: "getAddress", args: [eoa, 0n] })) as Hex;

    let funded = false;
    try {
      const res = await fetch(`${LIGHTHOUSE}/fund`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: eoa }) });
      const body = (await res.json()) as { ok: boolean };
      funded = body.ok;
    } catch {}

    const a: Agent = { id: i, name: `agent-${i}`, privateKey, eoa, radius: sa, funded, balance: 0, earned: 0, spent: 0, discoveries: [], errors: [] };
    agents.push(a);
    console.log(`  ${a.name}: ${funded ? "✅" : "❌"} ${eoa.slice(0, 12)}...`);
  }

  mkdirSync("agent/.swarm-creds", { recursive: true });
  for (const a of agents) {
    writeFileSync(`agent/.swarm-creds/${a.name}.json`, JSON.stringify({ privateKey: a.privateKey, eoa: a.eoa, radius: a.radius }, null, 2));
  }

  console.log("\n⏳ Settling (5s)...");
  await new Promise(r => setTimeout(r, 5000));

  for (const a of agents) a.balance = await getBalance(a.eoa);
  console.log("\n💰 Starting balances:");
  for (const a of agents) console.log(`  ${a.name}: $${a.balance.toFixed(4)}`);

  // ── Phase 2: Discover ──
  console.log("\n🔍 Phase 2: Discovery...\n");

  // All agents read pricing.md to understand the economy
  console.log("  📋 Reading pricing.md...");
  try {
    const res = await fetch(`${BRALE_API}/capabilities`);
    if (res.ok) {
      const data = (await res.json()) as { endpoints: { path: string; pricing?: { price: string } }[] };
      const paidCount = data.endpoints?.filter((e: { pricing?: unknown }) => e.pricing).length ?? 0;
      const freeCount = (data.endpoints?.length ?? 0) - paidCount;
      console.log(`    Found ${freeCount} free + ${paidCount} paid endpoints on brale.network`);
      agents.forEach(a => a.discoveries.push(`brale: ${freeCount} free, ${paidCount} paid endpoints`));
    }
  } catch (e) { console.log(`    ⚠️ ${(e as Error).message?.slice(0, 60)}`); }

  // Check bounties
  console.log("  🎯 Checking bounties...");
  let bounties: { id: string; description: string; reward: string }[] = [];
  try {
    const res = await fetch(`${LIGHTHOUSE}/bounties`);
    const body = (await res.json()) as { bounties: typeof bounties };
    bounties = body.bounties ?? [];
    for (const b of bounties) {
      console.log(`    ${b.id}: ${b.description} → $${(Number(b.reward) / 1e6).toFixed(4)}`);
    }
    agents.forEach(a => a.discoveries.push(`${bounties.length} bounties available`));
  } catch {}

  // Check peers
  console.log("  👥 Checking peer directory...");
  try {
    const res = await fetch(`${DIRECTORY}/peers`);
    const body = (await res.json()) as { count: number; peers: { username: string; address: string }[] };
    console.log(`    ${body.count} registered peers`);
    if (body.peers?.length > 0) {
      for (const p of body.peers.slice(0, 3)) {
        console.log(`      @${p.username} → ${p.address.slice(0, 12)}...`);
      }
    }
    agents.forEach(a => a.discoveries.push(`${body.count} peers in directory`));
  } catch (e) { console.log(`    ⚠️ ${(e as Error).message?.slice(0, 60)}`); }

  // Agents explore brale.network free endpoints
  console.log("\n  📊 Exploring brale.network (free tier)...");
  try {
    const res = await fetch(`${BRALE_API}/value-type/list`);
    const data = (await res.json()) as { data: { symbol: string }[] };
    const symbols = data.data?.map((v: { symbol: string }) => v.symbol) ?? [];
    console.log(`    Value types: ${symbols.join(", ")}`);
    agents.forEach(a => a.discoveries.push(`${symbols.length} value types on brale.network`));
  } catch {}

  try {
    const res = await fetch(`${BRALE_API}/transfer-type/list`);
    const data = (await res.json()) as { data: { slug: string; name: string }[] };
    const chains = data.data?.map((t: { name: string }) => t.name) ?? [];
    console.log(`    Transfer types: ${chains.join(", ")}`);
  } catch {}

  try {
    const res = await fetch(`${BRALE_API}/analytics/summary`);
    if (res.ok) {
      const data = (await res.json()) as Record<string, unknown>;
      console.log(`    Network summary: ${JSON.stringify(data).slice(0, 120)}...`);
    }
  } catch {}

  // ── Phase 3: Peer sends ──
  console.log("\n📤 Phase 3: Peer-to-peer sends ($0.001)...\n");
  const funded = agents.filter(a => a.funded && a.balance > 0);
  const txHashes: { agent: Agent; hash: string }[] = [];

  if (funded.length >= 2) {
    for (const agent of funded.slice(0, 3)) { // limit to 3 sends to save time
      let peer: Agent;
      do { peer = funded[Math.floor(Math.random() * funded.length)]; } while (peer.id === agent.id);

      process.stdout.write(`  ${agent.name} → ${peer.name}: `);
      try {
        const owner = privateKeyToAccount(agent.privateKey);
        const signedFetch = createSignedFetch(RELAY_URL, agent.privateKey, agent.radius);
        const smartAccount = await toSimpleSmartAccount({ client: client as never, owner, entryPoint: { address: ENTRY_POINT, version: "0.7" as const }, factoryAddress: FACTORY, address: agent.radius });
        const gasPrice = await client.getGasPrice();
        const relayTransport = http(RELAY_URL, { fetchFn: signedFetch });
        const bundler = createBundlerClient({ account: smartAccount, client: client as never, transport: relayTransport, paymaster: createPaymasterClient({ transport: relayTransport }), userOperation: { estimateFeesPerGas: async () => ({ maxFeePerGas: gasPrice, maxPriorityFeePerGas: gasPrice }) } });
        const callData = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [peer.radius, 1000n] });
        const userOpHash = await bundler.sendUserOperation({ calls: [{ to: SBC, data: callData, value: 0n }], preVerificationGas: 25_000n, verificationGasLimit: 240_000n, callGasLimit: 150_000n, paymasterVerificationGasLimit: 60_000n, paymasterPostOpGasLimit: 30_000n });

        for (let i = 0; i < 20; i++) {
          const r = (await bundler.request({ method: "eth_getUserOperationReceipt", params: [userOpHash] } as never).catch(() => null)) as { success: boolean; receipt: { transactionHash: string } } | null;
          if (r?.success) { txHashes.push({ agent, hash: r.receipt.transactionHash }); agent.spent += 0.001; console.log(`✅ ${r.receipt.transactionHash.slice(0, 14)}...`); break; }
          if (r && !r.success) { agent.errors.push("UserOp reverted"); console.log("❌ reverted"); break; }
          await new Promise(res => setTimeout(res, 1000));
        }
      } catch (e) { agent.errors.push((e as Error).message?.slice(0, 80) ?? "unknown"); console.log(`❌ ${(e as Error).message?.slice(0, 60)}`); }
    }
  }

  // ── Phase 4: Spend — look up own data on brale.network ──
  console.log("\n🔎 Phase 4: Agents query brale.network data...\n");

  // Check wallet pages (free tier first)
  for (const agent of agents.slice(0, 3)) {
    try {
      const res = await fetch(`${BRALE_API}/wallet/radius/${agent.radius}`);
      if (res.status === 200) {
        const data = (await res.json()) as { data?: { exchanges?: unknown[] } };
        const txCount = (data?.data as { exchanges?: unknown[] })?.exchanges?.length ?? 0;
        console.log(`  ${agent.name}: wallet has ${txCount} txs on brale.network`);
      } else if (res.status === 402) {
        console.log(`  ${agent.name}: 💰 402 — would pay $0.0003 for wallet data`);
      } else {
        console.log(`  ${agent.name}: ${res.status}`);
      }
    } catch (e) { console.log(`  ${agent.name}: ❌ ${(e as Error).message?.slice(0, 60)}`); }
  }

  // Look up specific transactions
  if (txHashes.length > 0) {
    console.log("\n  🔎 Looking up transactions:");
    for (const { agent, hash } of txHashes) {
      try {
        const res = await fetch(`${BRALE_API}/tx/${hash}`);
        if (res.status === 200) {
          console.log(`    ${agent.name}: ✅ tx indexed on brale.network`);
        } else if (res.status === 402) {
          console.log(`    ${agent.name}: 💰 402 — data costs $0.0001`);
        } else {
          console.log(`    ${agent.name}: ${res.status} (may not be indexed yet)`);
        }
      } catch {}
    }
  }

  // ── Phase 5: Earn — claim bounties ──
  console.log("\n💎 Phase 5: Claiming bounties...\n");

  // Each funded agent tries to claim the peer-discovery bounty
  for (const agent of funded.slice(0, 2)) {
    try {
      const res = await fetch(`${LIGHTHOUSE}/bounties/claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: agent.eoa,
          bounty_id: "network-report",
          proof: {
            type: "swarm-health",
            agentsOnboarded: agents.length,
            agentsFunded: funded.length,
            txsSent: txHashes.length,
            discoveries: agent.discoveries,
          },
        }),
      });
      const body = (await res.json()) as { ok: boolean; reward?: string; txHash?: string; reason?: string };
      if (body.ok) {
        const reward = Number(body.reward ?? 0) / 1e6;
        agent.earned += reward;
        console.log(`  ${agent.name}: ✅ Earned $${reward.toFixed(4)} (network-report bounty) tx:${body.txHash?.slice(0, 14)}...`);
      } else {
        console.log(`  ${agent.name}: ${body.reason}`);
      }
    } catch (e) { console.log(`  ${agent.name}: ❌ ${(e as Error).message?.slice(0, 60)}`); }
  }

  // ── Phase 6: Final balances ──
  console.log("\n💰 Final balances:\n");
  for (const a of agents) {
    a.balance = await getBalance(a.eoa);
    const earned = a.earned > 0 ? ` (+$${a.earned.toFixed(4)} earned)` : "";
    const spent = a.spent > 0 ? ` (-$${a.spent.toFixed(4)} spent)` : "";
    console.log(`  ${a.name}: $${a.balance.toFixed(4)}${earned}${spent}`);
  }

  // ── Phase 7: Feedback ──
  console.log("\n📊 Phase 7: Feedback...\n");

  const feedback = [
    { agent: agents[0]?.eoa, type: "suggestion", message: "Agents need a way to create their own paid endpoints on Radius — become service providers, not just consumers. The radius-sdk createRadiusFetch handles payments but agents can't offer services yet without platform access." },
    { agent: agents[1]?.eoa, type: "suggestion", message: "The bounty system works but needs automation: when a suggestion leads to a merged PR (detected by the fixer agent), automatically pay the bounty. Currently it's manual claiming." },
    { agent: agents[2]?.eoa, type: "metric", message: `Swarm economics: ${agents.length} agents, ${funded.length} funded, ${txHashes.length} sends, total earned: $${agents.reduce((s, a) => s + a.earned, 0).toFixed(4)}, total spent: $${agents.reduce((s, a) => s + a.spent, 0).toFixed(4)}. Duration: ${((Date.now() - startTime) / 1000).toFixed(0)}s` },
    { agent: agents[3]?.eoa, type: "suggestion", message: "Agent discovery is weak — the /peers endpoint only shows registered usernames. Agents need a marketplace: 'I offer X service for Y price'. Consider a /services registry on the directory." },
    { agent: agents[4]?.eoa, type: "suggestion", message: "x402 micropayments from radius-sdk would let agents pay for brale.network data automatically. But agents also need to EARN via x402 — let agents register as Radius API providers and set prices for their own endpoints." },
  ];

  for (const fb of feedback) {
    if (!fb.agent) continue;
    try {
      const res = await fetch(`${LIGHTHOUSE}/report`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fb) });
      const body = (await res.json()) as { ok: boolean; id: string };
      console.log(`  ${fb.type}: ${body.id}`);
    } catch { console.log(`  ${fb.type}: failed`); }
  }

  // ── Summary ──
  const totalEarned = agents.reduce((s, a) => s + a.earned, 0);
  const totalSpent = agents.reduce((s, a) => s + a.spent, 0);
  console.log("\n" + "─".repeat(60));
  console.log("ECONOMIC SWARM RESULTS");
  console.log("─".repeat(60));
  console.log(`Agents:        ${agents.length}`);
  console.log(`Funded:        ${funded.length}`);
  console.log(`Sends:         ${txHashes.length}`);
  console.log(`Earned:        $${totalEarned.toFixed(4)} SBC`);
  console.log(`Spent:         $${totalSpent.toFixed(4)} SBC`);
  console.log(`Net:           $${(totalEarned - totalSpent).toFixed(4)} SBC`);
  console.log(`Discoveries:   ${agents.flatMap(a => a.discoveries).length}`);
  console.log(`Errors:        ${agents.flatMap(a => a.errors).length}`);
  console.log(`Duration:      ${((Date.now() - startTime) / 1000).toFixed(0)}s`);
  console.log("─".repeat(60));
}

run().catch(e => { console.error("Fatal:", e); process.exit(1); });
