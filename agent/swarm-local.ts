#!/usr/bin/env npx tsx
/**
 * Local 5-agent swarm test against localhost lighthouse.
 * Each agent: self-onboard → fund → send $0.01 to random peer → report feedback.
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
import {
  createBundlerClient,
  createPaymasterClient,
} from "viem/account-abstraction";

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const RELAY_URL = "https://simple-relay.brale-net.workers.dev/rpc/radius";
const LIGHTHOUSE_URL = "http://localhost:8787";
const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;
const SEND_AMOUNT = 10000n; // $0.01

const factoryAbi = parseAbi([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

interface Agent {
  id: number;
  name: string;
  privateKey: Hex;
  eoa: Hex;
  radius: Hex;
  funded: boolean;
  balance: bigint;
  sentTo: string | null;
  sendTxHash: string | null;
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

const radius = {
  id: 723487,
  name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.radiustech.xyz"] } },
};

async function run() {
  const NUM_AGENTS = parseInt(process.argv[2] ?? "5", 10);
  const client = createPublicClient({ chain: radius as never, transport: http(RADIUS_RPC) });

  console.log("🤖 Spawning 5 agents...\n");

  // ── Phase 1: Create & Fund ──
  const agents: Agent[] = [];
  for (let i = 0; i < NUM_AGENTS; i++) {
    const privateKey = generatePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const eoa = account.address;
    const sa = (await client.readContract({
      address: FACTORY,
      abi: factoryAbi,
      functionName: "getAddress",
      args: [eoa, 0n],
    })) as Hex;

    const name = `agent-${i}`;
    console.log(`  ${name}: EOA ${eoa.slice(0, 10)}... SA ${sa.slice(0, 10)}...`);

    // Fund via lighthouse
    let funded = false;
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/fund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: eoa }),
      });
      const body = (await res.json()) as { ok: boolean; txHash?: string; reason?: string };
      if (body.ok) {
        console.log(`    ✅ Funded: tx ${body.txHash?.slice(0, 14)}...`);
        funded = true;
      } else {
        console.log(`    ⚠️  Fund declined: ${body.reason}`);
      }
    } catch (e) {
      console.log(`    ❌ Fund failed: ${(e as Error).message?.slice(0, 60)}`);
    }

    agents.push({ id: i, name, privateKey, eoa, radius: sa, funded, balance: 0n, sentTo: null, sendTxHash: null, error: null });
  }

  // Wait a bit for funds to settle
  console.log("\n⏳ Waiting 5s for funds to settle...\n");
  await new Promise((r) => setTimeout(r, 5000));

  // Check balances
  for (const agent of agents) {
    try {
      agent.balance = await client.readContract({
        address: SBC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [agent.radius],
      });
      console.log(`  ${agent.name}: $${(Number(agent.balance) / 1e6).toFixed(4)} SBC`);
    } catch {
      console.log(`  ${agent.name}: balance check failed`);
    }
  }

  // ── Phase 2: Peer-to-peer sends ──
  console.log("\n📤 Phase 2: Peer-to-peer sends...\n");
  const fundedAgents = agents.filter((a) => a.funded && a.balance > 0n);

  if (fundedAgents.length < 2) {
    console.warn("⚠️  Not enough funded agents for peer sends.");
  } else {
    for (const agent of fundedAgents) {
      // Pick random peer
      let peer: Agent;
      do {
        peer = fundedAgents[Math.floor(Math.random() * fundedAgents.length)];
      } while (peer.id === agent.id);

      console.log(`  ${agent.name} → ${peer.name} ($0.01 SBC)...`);

      try {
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
          args: [peer.radius, SEND_AMOUNT],
        });

        const userOpHash = await bundler.sendUserOperation({
          calls: [{ to: SBC, data: callData, value: 0n }],
          preVerificationGas: 25_000n,
          verificationGasLimit: 240_000n,
          callGasLimit: 150_000n,
          paymasterVerificationGasLimit: 60_000n,
          paymasterPostOpGasLimit: 30_000n,
        });

        // Wait for receipt (up to 20s)
        let confirmed = false;
        for (let i = 0; i < 20; i++) {
          const r = (await bundler
            .request({ method: "eth_getUserOperationReceipt", params: [userOpHash] } as never)
            .catch(() => null)) as { success: boolean; receipt: { transactionHash: string } } | null;
          if (r?.success) {
            agent.sentTo = peer.name;
            agent.sendTxHash = r.receipt.transactionHash;
            confirmed = true;
            console.log(`    ✅ Confirmed: ${r.receipt.transactionHash.slice(0, 14)}...`);
            break;
          }
          if (r && !r.success) {
            agent.error = "UserOp reverted";
            console.log(`    ❌ Reverted`);
            break;
          }
          await new Promise((res) => setTimeout(res, 1000));
        }
        if (!confirmed && !agent.error) {
          agent.error = "receipt timeout";
          console.log(`    ⏳ Timeout (tx may still confirm)`);
        }
      } catch (e) {
        agent.error = (e as Error).message?.slice(0, 120) ?? "unknown error";
        console.log(`    ❌ ${agent.error.slice(0, 80)}`);
      }
    }
  }

  // ── Phase 3: Check final balances ──
  console.log("\n💰 Final balances:\n");
  for (const agent of agents) {
    try {
      const bal = await client.readContract({
        address: SBC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [agent.radius],
      });
      const delta = Number(bal) - Number(agent.balance);
      const prefix = delta > 0 ? "+" : "";
      console.log(`  ${agent.name}: $${(Number(bal) / 1e6).toFixed(4)} (${prefix}${(delta / 1e6).toFixed(4)})`);
    } catch {
      console.log(`  ${agent.name}: balance check failed`);
    }
  }

  // ── Phase 4: Submit real feedback ──
  console.log("\n📊 Phase 4: Submitting agent feedback...\n");

  const feedbackItems = [
    {
      type: "suggestion",
      message: "Agents need a way to check their own SBC balance via a simple REST endpoint rather than making raw RPC calls. Add GET /balance/:address to the lighthouse or directory.",
    },
    {
      type: "suggestion",
      message: "The onboarding flow requires agents to manually derive their SimpleAccount address via a contract read. The lighthouse /fund response should return the derived SA address alongside the txHash so agents don't need a separate RPC call.",
    },
    {
      type: "suggestion",
      message: "There's no way for an agent to discover other agents to transact with. Add a GET /peers endpoint to the directory that returns a list of recently-registered addresses.",
    },
    {
      type: "error",
      message: "When an agent's balance is exactly $0.01 and they try to send $0.01, the transaction succeeds but leaves a dust balance from rounding. The send amount should account for this or the UI should warn about dust.",
    },
    {
      type: "suggestion",
      message: "Agent self-onboarding requires installing viem, permissionless, and understanding UserOps. Provide a single POST /send endpoint on the lighthouse that accepts {from_key, to, amount} and handles the entire UserOp construction server-side. This would let any HTTP-capable agent transact without blockchain knowledge.",
    },
  ];

  for (let i = 0; i < agents.length && i < feedbackItems.length; i++) {
    const agent = agents[i];
    const fb = feedbackItems[i];
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: agent.eoa,
          type: fb.type,
          message: fb.message,
          context: { agentName: agent.name, funded: agent.funded, sentTo: agent.sentTo },
        }),
      });
      const body = (await res.json()) as { ok: boolean; id: string };
      console.log(`  ${agent.name}: ${fb.type} → ${body.id}`);
    } catch (e) {
      console.log(`  ${agent.name}: report failed`);
    }
  }

  // ── Summary ──
  console.log("\n" + "─".repeat(60));
  console.log("SWARM RESULTS");
  console.log("─".repeat(60));
  console.log(`Agents:    ${agents.length}`);
  console.log(`Funded:    ${agents.filter((a) => a.funded).length}`);
  console.log(`Sent:      ${agents.filter((a) => a.sentTo).length}`);
  console.log(`Errors:    ${agents.filter((a) => a.error).length}`);
  console.log(`Feedback:  ${feedbackItems.length} reports submitted`);
  console.log("─".repeat(60));

  // Print collected suggestions
  console.log("\n📋 All feedback via /reports:\n");
  const reportsRes = await fetch(`${LIGHTHOUSE_URL}/reports`);
  const reports = (await reportsRes.json()) as { total: number; counts: Record<string, number>; suggestions: { message: string }[] };
  console.log(`  Total reports: ${reports.total}`);
  console.log(`  By type:`, reports.counts);
  if (reports.suggestions.length > 0) {
    console.log(`\n  Suggestions that would improve the app:`);
    for (const s of reports.suggestions) {
      console.log(`    • ${s.message.slice(0, 120)}`);
    }
  }
}

run().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
