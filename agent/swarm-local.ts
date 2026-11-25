#!/usr/bin/env npx tsx
/**
 * Local agent swarm test against localhost lighthouse.
 *
 * Each agent:
 * 1. Self-onboard (generate key, derive SA)
 * 2. Get funded via lighthouse ($0.01)
 * 3. Send $0.001 to a random peer
 * 4. Look up their transaction on brale.network/api (paid: $0.001/req via x402)
 * 5. Check their balance via lighthouse /balance
 * 6. Report feedback on what worked and what didn't
 */
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  http,
  parseAbi,
  getAddress,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { toSimpleSmartAccount } from "permissionless/accounts";
import {
  createBundlerClient,
  createPaymasterClient,
} from "viem/account-abstraction";
import { writeFileSync, mkdirSync } from "node:fs";

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const RELAY_URL = "https://simple-relay.brale-net.workers.dev/rpc/radius";
const LIGHTHOUSE_URL = "http://localhost:8787";
const BRALE_API = "https://brale.network/api";
const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;
const SEND_AMOUNT = 1000n; // $0.001 SBC — small sends so agents keep funds for API calls

const factoryAbi = parseAbi([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

const radius = {
  id: 723487,
  name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: [RADIUS_RPC] } },
};

interface Agent {
  id: number;
  name: string;
  privateKey: Hex;
  eoa: Hex;
  radius: Hex;
  funded: boolean;
  sentTo: string | null;
  sendTxHash: string | null;
  txLookup: string | null;
  error: string | null;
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
      bodyHash = Array.from(new Uint8Array(hashBuffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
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

async function sendSbc(agent: Agent, to: Hex, amount: bigint, client: ReturnType<typeof createPublicClient>): Promise<string | null> {
  const owner = privateKeyToAccount(agent.privateKey);
  const signedFetch = createSignedFetch(RELAY_URL, agent.privateKey, agent.radius);

  const smartAccount = await toSimpleSmartAccount({
    client: client as never,
    owner,
    entryPoint: { address: ENTRY_POINT, version: "0.7" as const },
    factoryAddress: FACTORY,
    address: agent.radius,
  });

  const gasPrice = await client.getGasPrice();
  const relayTransport = http(RELAY_URL, { fetchFn: signedFetch });
  const paymaster = createPaymasterClient({ transport: relayTransport });
  const bundler = createBundlerClient({
    account: smartAccount,
    client: client as never,
    transport: relayTransport,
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
      .request({ method: "eth_getUserOperationReceipt", params: [userOpHash] } as never)
      .catch(() => null)) as { success: boolean; receipt: { transactionHash: string } } | null;
    if (r?.success) return r.receipt.transactionHash;
    if (r && !r.success) throw new Error("UserOp reverted");
    await new Promise((res) => setTimeout(res, 1000));
  }
  return null; // timeout
}

async function run() {
  const NUM_AGENTS = parseInt(process.argv[2] ?? "5", 10);
  const client = createPublicClient({ chain: radius as never, transport: http(RADIUS_RPC) });

  console.log(`\n🤖 Swarm Test: ${NUM_AGENTS} agents\n`);

  // ── Phase 1: Create & Fund ──
  console.log("📡 Phase 1: Self-onboarding...\n");
  const agents: Agent[] = [];
  for (let i = 0; i < NUM_AGENTS; i++) {
    const privateKey = generatePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const eoa = account.address;
    const sa = (await client.readContract({
      address: FACTORY, abi: factoryAbi, functionName: "getAddress", args: [eoa, 0n],
    })) as Hex;

    const name = `agent-${i}`;
    process.stdout.write(`  ${name}: `);

    let funded = false;
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/fund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: eoa }),
      });
      const body = (await res.json()) as { ok: boolean; txHash?: string; reason?: string };
      if (body.ok) {
        console.log(`✅ funded (${body.txHash?.slice(0, 14)}...)`);
        funded = true;
      } else {
        console.log(`⚠️ ${body.reason}`);
      }
    } catch (e) {
      console.log(`❌ ${(e as Error).message?.slice(0, 60)}`);
    }

    agents.push({ id: i, name, privateKey, eoa, radius: sa, funded, sentTo: null, sendTxHash: null, txLookup: null, error: null });
  }

  // Save credentials to disk
  mkdirSync("agent/.swarm-creds", { recursive: true });
  for (const a of agents) {
    writeFileSync(`agent/.swarm-creds/${a.name}.json`, JSON.stringify({
      privateKey: a.privateKey, eoa: a.eoa, radius: a.radius, funded: a.funded,
    }, null, 2));
  }
  console.log(`\n  💾 Saved creds to agent/.swarm-creds/\n`);

  // Wait for funds
  console.log("⏳ Waiting 5s for funds to settle...\n");
  await new Promise((r) => setTimeout(r, 5000));

  // Check balances via lighthouse
  console.log("💰 Balances (via lighthouse /balance):\n");
  for (const agent of agents) {
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/balance/${agent.eoa}`);
      const body = (await res.json()) as { ok: boolean; displayTotal: string; balances: { sa: string } };
      if (body.ok) {
        console.log(`  ${agent.name}: ${body.displayTotal} (SA: ${body.balances.sa} raw)`);
      }
    } catch {
      console.log(`  ${agent.name}: balance check failed`);
    }
  }

  // ── Phase 2: Peer-to-peer sends ──
  console.log("\n📤 Phase 2: Peer sends ($0.001 each)...\n");
  const fundedAgents = agents.filter((a) => a.funded);

  if (fundedAgents.length >= 2) {
    for (const agent of fundedAgents) {
      let peer: Agent;
      do { peer = fundedAgents[Math.floor(Math.random() * fundedAgents.length)]; }
      while (peer.id === agent.id && fundedAgents.length > 1);

      process.stdout.write(`  ${agent.name} → ${peer.name}: `);
      try {
        const txHash = await sendSbc(agent, peer.radius, SEND_AMOUNT, client);
        if (txHash) {
          agent.sentTo = peer.name;
          agent.sendTxHash = txHash;
          console.log(`✅ ${txHash.slice(0, 14)}...`);
        } else {
          agent.error = "receipt timeout";
          console.log("⏳ timeout");
        }
      } catch (e) {
        agent.error = (e as Error).message?.slice(0, 100) ?? "unknown";
        console.log(`❌ ${agent.error.slice(0, 60)}`);
      }
    }
  }

  // ── Phase 3: Use brale.network API ──
  console.log("\n🔍 Phase 3: Agents explore brale.network API...\n");

  // Free endpoints first — agents learn about the network
  try {
    const res = await fetch(`${BRALE_API}/value-type/list`);
    const data = (await res.json()) as { data: { symbol: string; name: string }[] };
    const symbols = data.data?.map((v: { symbol: string }) => v.symbol).join(", ") ?? "unknown";
    console.log(`  📊 Value types on brale.network: ${symbols}`);
  } catch (e) {
    console.log(`  ⚠️ Could not fetch value types: ${(e as Error).message?.slice(0, 60)}`);
  }

  try {
    const res = await fetch(`${BRALE_API}/price/list`);
    const data = (await res.json()) as { data: { value_type: string; price: string }[] };
    if (data.data) {
      console.log("  💲 Current prices:");
      for (const p of data.data.slice(0, 5)) {
        console.log(`     ${p.value_type}: $${p.price}`);
      }
    }
  } catch (e) {
    console.log(`  ⚠️ Could not fetch prices`);
  }

  // Agents with tx hashes try to look up their transactions (paid endpoint)
  const agentsWithTx = agents.filter((a) => a.sendTxHash);
  if (agentsWithTx.length > 0) {
    console.log("\n  🔎 Agents looking up their own transactions on brale.network:");
    for (const agent of agentsWithTx) {
      const txUrl = `${BRALE_API}/tx/radius/sbc/${agent.sendTxHash}`;
      try {
        const res = await fetch(txUrl);
        if (res.status === 200) {
          const data = (await res.json()) as Record<string, unknown>;
          agent.txLookup = "found";
          console.log(`    ${agent.name}: ✅ Found tx on brale.network (free tier)`);
        } else if (res.status === 402) {
          agent.txLookup = "402-needs-payment";
          console.log(`    ${agent.name}: 💰 402 Payment Required — would pay $0.001 SBC for data`);
        } else if (res.status === 404) {
          agent.txLookup = "not-indexed-yet";
          console.log(`    ${agent.name}: ⏳ Not indexed yet (tx too recent)`);
        } else {
          agent.txLookup = `http-${res.status}`;
          console.log(`    ${agent.name}: ${res.status} ${res.statusText}`);
        }
      } catch (e) {
        console.log(`    ${agent.name}: ❌ ${(e as Error).message?.slice(0, 60)}`);
      }
    }
  }

  // ── Phase 4: Check wallet pages on brale.network ──
  console.log("\n  🏦 Agents checking their wallet pages:");
  for (const agent of agents.slice(0, 3)) {
    const walletUrl = `${BRALE_API}/wallet/radius/${agent.radius}`;
    try {
      const res = await fetch(walletUrl);
      if (res.status === 200) {
        console.log(`    ${agent.name}: ✅ Wallet page exists`);
      } else if (res.status === 402) {
        console.log(`    ${agent.name}: 💰 402 — wallet data is paid ($0.001 SBC)`);
      } else if (res.status === 404) {
        console.log(`    ${agent.name}: 📭 No wallet history yet`);
      } else {
        console.log(`    ${agent.name}: ${res.status}`);
      }
    } catch (e) {
      console.log(`    ${agent.name}: ❌ ${(e as Error).message?.slice(0, 60)}`);
    }
  }

  // ── Phase 5: Final balances ──
  console.log("\n💰 Final balances:\n");
  for (const agent of agents) {
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/balance/${agent.eoa}`);
      const body = (await res.json()) as { ok: boolean; displayTotal: string };
      console.log(`  ${agent.name}: ${body.displayTotal}`);
    } catch {
      console.log(`  ${agent.name}: check failed`);
    }
  }

  // ── Phase 6: Submit feedback ──
  console.log("\n📊 Phase 6: Agent feedback...\n");

  const feedbackItems: { agent: string; type: string; message: string; context: Record<string, unknown> }[] = [];

  for (const agent of agents) {
    // Every agent reports their experience
    if (agent.funded && agent.sendTxHash) {
      feedbackItems.push({
        agent: agent.eoa,
        type: "metric",
        message: `Self-onboard + fund + send completed successfully. Tx: ${agent.sendTxHash}`,
        context: { sentTo: agent.sentTo, txLookup: agent.txLookup },
      });
    } else if (agent.funded && agent.error) {
      feedbackItems.push({
        agent: agent.eoa,
        type: "error",
        message: `Funded but send failed: ${agent.error}`,
        context: { sentTo: agent.sentTo },
      });
    }
  }

  // Add targeted improvement suggestions based on what happened
  feedbackItems.push({
    agent: agents[0]?.eoa ?? "swarm",
    type: "suggestion",
    message: "Agents should be able to pay for brale.network API data using their SBC balance via x402. This creates a real economic loop: get funded → transact → pay for transaction intelligence → give feedback.",
    context: {},
  });

  if (agentsWithTx.some((a) => a.txLookup === "not-indexed-yet")) {
    feedbackItems.push({
      agent: agents[0]?.eoa ?? "swarm",
      type: "suggestion",
      message: "Transaction indexing lag: agents can't look up their own recent transactions on brale.network. Consider a webhook or push notification when a tx is indexed, so agents can react immediately.",
      context: {},
    });
  }

  feedbackItems.push({
    agent: agents[0]?.eoa ?? "swarm",
    type: "suggestion",
    message: "Receipt polling (up to 30s) is the biggest time sink. Add a WebSocket or SSE endpoint on the relay that pushes UserOp receipts in real-time. This would cut agent latency from ~10s to <1s per send.",
    context: {},
  });

  for (const fb of feedbackItems) {
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fb),
      });
      const body = (await res.json()) as { ok: boolean; id: string };
      console.log(`  ${fb.type}: ${body.id}`);
    } catch {
      console.log(`  ${fb.type}: report failed`);
    }
  }

  // ── Summary ──
  console.log("\n" + "─".repeat(60));
  console.log("SWARM RESULTS");
  console.log("─".repeat(60));
  console.log(`Agents:        ${agents.length}`);
  console.log(`Funded:        ${agents.filter((a) => a.funded).length}`);
  console.log(`Sent:          ${agents.filter((a) => a.sendTxHash).length}`);
  console.log(`Tx lookups:    ${agents.filter((a) => a.txLookup).length}`);
  console.log(`Errors:        ${agents.filter((a) => a.error).length}`);
  console.log(`Feedback:      ${feedbackItems.length} reports`);
  console.log(`Creds saved:   agent/.swarm-creds/`);
  console.log("─".repeat(60));
}

run().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
