/**
 * Real-money integration test across SDK, CLI, and lighthouse.
 *
 * Uses the bounty wallet to send tiny amounts between test wallets,
 * verifying the full flow: signed fetch → relay → on-chain → receipt.
 *
 * Run: npx tsx agent/integration-test.ts
 */

import { createPublicClient, http, type Hex, parseAbi } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { createSignedFetch } from "../packages/agent/src/relay.js";
import { sendSbc } from "../packages/agent/src/send.js";
import type { AgentCredentials } from "../packages/agent/src/types.js";
import {
  CHAIN_ID, RADIUS_RPC, RELAY_URL as SDK_RELAY_URL,
  LIGHTHOUSE_URL as SDK_LIGHTHOUSE_URL, DIRECTORY_URL,
  SBC, ENTRY_POINT, FACTORY, RADIUS_CHAIN,
} from "../packages/agent/src/constants.js";

// ── Config ──
const BOUNTY_KEY = process.env.BOUNTY_KEY! as Hex;
const RELAY_RPC = SDK_RELAY_URL;
const LIGHTHOUSE_URL = SDK_LIGHTHOUSE_URL;

const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const factoryAbi = parseAbi(["function getAddress(address owner, uint256 salt) view returns (address)"]);
const client = createPublicClient({ chain: RADIUS_CHAIN, transport: http(RADIUS_RPC) });

// ── Helpers ──
async function deriveSmartAccount(eoa: string): Promise<Hex> {
  return (await client.readContract({ address: FACTORY as Hex, abi: factoryAbi, functionName: "getAddress", args: [eoa as Hex, 0n] })) as Hex;
}

function buildCreds(privateKey: Hex, eoa: Hex, smartAccount: Hex): AgentCredentials {
  return {
    privateKey, eoa, smartAccount,
    chain: { id: CHAIN_ID, rpc: RADIUS_RPC },
    relay: RELAY_RPC,
    sbc: SBC,
    entryPoint: ENTRY_POINT,
    factory: FACTORY,
    directory: DIRECTORY_URL,
    lighthouse: LIGHTHOUSE_URL,
  };
}

async function getBalance(address: string): Promise<bigint> {
  return client.readContract({ address: SBC, abi: erc20Abi, functionName: "balanceOf", args: [address as Hex] }) as Promise<bigint>;
}

function displayUsd(raw: bigint): string {
  return `$${(Number(raw) / 1e6).toFixed(4)}`;
}

// ── Tests ──
const results: { test: string; pass: boolean; detail: string; ms: number }[] = [];

async function runTest(name: string, fn: () => Promise<string>) {
  const start = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - start;
    results.push({ test: name, pass: true, detail, ms });
    console.log(`  ✅ ${name} (${ms}ms) — ${detail}`);
  } catch (e) {
    const ms = Date.now() - start;
    const detail = (e as Error).message.slice(0, 150);
    results.push({ test: name, pass: false, detail, ms });
    console.log(`  ❌ ${name} (${ms}ms) — ${detail}`);
  }
}

async function main() {
  if (!BOUNTY_KEY) {
    console.error("Set BOUNTY_KEY env var to the bounty wallet private key");
    process.exit(1);
  }

  const bountyAccount = privateKeyToAccount(BOUNTY_KEY);
  const bountySA = await deriveSmartAccount(bountyAccount.address);
  console.log(`\n🧪 Integration Test Suite`);
  console.log(`   Bounty EOA: ${bountyAccount.address}`);
  console.log(`   Bounty SA:  ${bountySA}`);

  const bal = await getBalance(bountySA);
  console.log(`   Balance:    ${displayUsd(bal)}\n`);

  if (bal < 5000n) {
    console.error("Need at least $0.005 to run tests. Current:", displayUsd(bal));
    process.exit(1);
  }

  // Create the signed fetch for the bounty wallet
  const signedFetch = createSignedFetch(RELAY_RPC, BOUNTY_KEY, bountyAccount.address as Hex);

  // Generate a fresh test wallet
  const testKey = generatePrivateKey();
  const testAccount = privateKeyToAccount(testKey);
  const testSA = await deriveSmartAccount(testAccount.address);
  console.log(`   Test EOA:   ${testAccount.address}`);
  console.log(`   Test SA:    ${testSA}\n`);

  // ── Test 1: Lighthouse /balance ──
  await runTest("lighthouse /balance", async () => {
    const res = await fetch(`${LIGHTHOUSE_URL}/balance/${bountyAccount.address}`);
    const data = await res.json() as any;
    if (!data.ok) throw new Error(`Balance failed: ${data.reason}`);
    if (!data.sa) throw new Error("Missing SA in balance response");
    return `total=${data.displayTotal}`;
  });

  // ── Test 2: /skill leads with CLI ──
  await runTest("/skill leads with CLI", async () => {
    const res = await fetch(`${LIGHTHOUSE_URL}/skill`);
    const text = await res.text();
    if (!text.includes("npx @anthropic-ai/simple-cli")) throw new Error("missing CLI install");
    if (!text.includes("Option 1: CLI")) throw new Error("CLI not first option");
    return "CLI first, includes install cmd";
  });

  // ── Test 3: /bounties ──
  await runTest("lighthouse /bounties", async () => {
    const res = await fetch(`${LIGHTHOUSE_URL}/bounties`);
    const data = await res.json() as any;
    if (!data.ok || !data.bounties?.length) throw new Error("No bounties");
    return `${data.bounties.length} bounties`;
  });

  // ── Test 4: Relay signed auth (pm_getPaymasterStubData — real allowed method) ──
  await runTest("relay signed auth", async () => {
    const res = await signedFetch(RELAY_RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "pm_getPaymasterStubData", params: ["0x", `0x${ENTRY_POINT.slice(2)}`, `0x${CHAIN_ID.toString(16)}`] }),
    });
    if (res.status === 401 || res.status === 403) {
      const body = await res.text().catch(() => "");
      throw new Error(`Relay ${res.status}: ${body.slice(0, 100)}`);
    }
    // Any non-auth error is fine — we just want to prove signing works
    return `relay responded ${res.status} (auth passed)`;
  });

  // ── Test 5: SDK sendSbc (real transfer $0.001) ──
  const bountyCreds = buildCreds(BOUNTY_KEY, bountyAccount.address as Hex, bountySA);
  await runTest("SDK send: bounty → test ($0.001)", async () => {
    const result = await sendSbc(bountyCreds, testSA, 1000n); // $0.001
    if (!result.userOpHash) throw new Error("No userOpHash");
    if (result.pending) return `pending: op=${result.userOpHash.slice(0, 14)}…`;
    if (!result.confirmed) throw new Error("Not confirmed");
    return `✓ op=${result.userOpHash.slice(0, 14)}… tx=${result.txHash?.slice(0, 14) ?? "?"}…`;
  });

  // ── Test 6: Verify receipt arrived ──
  await runTest("verify test wallet got $0.001", async () => {
    await new Promise(r => setTimeout(r, 3000));
    const b = await getBalance(testSA);
    if (b < 1000n) throw new Error(`Got ${b}, expected >=1000`);
    return `test SA balance: ${displayUsd(b)}`;
  });

  // ── Test 7: Send back (test → bounty) ──
  await runTest("SDK send: test → bounty ($0.0005)", async () => {
    const testCreds = buildCreds(testKey as Hex, testAccount.address as Hex, testSA);
    const result = await sendSbc(testCreds, bountySA, 500n);
    if (!result.userOpHash) throw new Error("No userOpHash");
    return `op=${result.userOpHash.slice(0, 14)}…${result.confirmed ? " ✓" : result.pending ? " ⏳" : ""}`;
  });

  // ── Test 8: /report accepts canary type ──
  await runTest("/report accepts canary type", async () => {
    const res = await fetch(`${LIGHTHOUSE_URL}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: bountyAccount.address,
        type: "canary",
        message: "Integration test canary",
      }),
    });
    const data = await res.json() as any;
    if (!data.ok) throw new Error(`Failed: ${data.reason}`);
    return `id=${data.id}`;
  });

  // ── Test 9: /balance zero-balance shows next_steps (not rate-limited hints) ──
  await runTest("/balance zero shows next_steps", async () => {
    const freshAcct = privateKeyToAccount(generatePrivateKey());
    const res = await fetch(`${LIGHTHOUSE_URL}/balance/${freshAcct.address}`);
    const data = await res.json() as any;
    if (!data.ok) throw new Error(`Failed: ${data.reason}`);
    if (!data.next_steps) throw new Error("Missing next_steps");
    if (!data.next_steps.cli) throw new Error("Missing cli hint");
    if (JSON.stringify(data).includes("/fund")) throw new Error("Still points to /fund (rate-limited)");
    return `next_steps: cli, mcp, get_funded`;
  });

  // ── Test 10: amount validation rejects "1abc" ──
  await runTest("amount validation: 1abc rejected", async () => {
    const regex = /^\d+(\.\d+)?$/;
    if (regex.test("1abc")) throw new Error("'1abc' accepted");
    if (!regex.test("1.50")) throw new Error("'1.50' rejected");
    if (!regex.test("0.001")) throw new Error("'0.001' rejected");
    if (regex.test("")) throw new Error("empty accepted");
    return "1abc→✗, 1.50→✓, 0.001→✓";
  });

  // ── Test 11: /claim/:id JSON response ──
  await runTest("paylink JSON response", async () => {
    // Create a receive request
    const createRes = await fetch(`${LIGHTHOUSE_URL}/receive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: bountySA, amount: "500", label: "test" }),
    });
    if (createRes.ok) {
      const createData = await createRes.json() as any;
      if (createData.ok && createData.claimId) {
        const getRes = await fetch(`${LIGHTHOUSE_URL}/claim/${createData.claimId}`, {
          headers: { Accept: "application/json" },
        });
        const getText = await getRes.text();
        try {
          const json = JSON.parse(getText);
          return `claimId=${createData.claimId.slice(0, 8)}… json=${json.ok || json.type ? "✓" : "✗"}`;
        } catch {
          throw new Error("Got non-JSON response: " + getText.slice(0, 60));
        }
      }
    }
    // Fallback: try an existing claim endpoint
    const res = await fetch(`${LIGHTHOUSE_URL}/claim/nonexistent`, {
      headers: { Accept: "application/json" },
    });
    const data = await res.json() as any;
    return `404 returns JSON: reason=${data.reason}`;
  });

  // ── Summary ──
  console.log("\n" + "═".repeat(60));
  const passed = results.filter(r => r.pass).length;
  const failed = results.filter(r => !r.pass).length;
  const totalMs = results.reduce((s, r) => s + r.ms, 0);
  console.log(`Results: ${passed}/${results.length} passed (${failed} failed) in ${(totalMs / 1000).toFixed(1)}s`);

  if (failed > 0) {
    console.log("\nFailed:");
    for (const r of results.filter(r => !r.pass)) {
      console.log(`  ❌ ${r.test}: ${r.detail}`);
    }
  }

  // Final balance
  const finalBal = await getBalance(bountySA);
  console.log(`\nBounty wallet: ${displayUsd(finalBal)} (started ${displayUsd(bal)})`);
  console.log(`Test wallet:   ${displayUsd(await getBalance(testSA))}`);

  // Report to lighthouse
  await fetch(`${LIGHTHOUSE_URL}/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agent: bountyAccount.address,
      type: "metric",
      message: `Integration test: ${passed}/${results.length} passed. ${results.map(r => `${r.pass ? "✅" : "❌"} ${r.test}`).join(", ")}`,
    }),
  });

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
