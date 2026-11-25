#!/usr/bin/env npx tsx
/**
 * Agent Self-Onboarding Script (Mode B)
 *
 * Run: npx tsx agent/onboard.ts
 *
 * This script:
 * 1. Generates a fresh secp256k1 private key
 * 2. Derives EOA and Radius SimpleAccount addresses
 * 3. Calls the lighthouse for $0.11 SBC funding
 * 4. Prints credentials ready for the agent to use
 */
import {
  createPublicClient,
  http,
  parseAbi,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;
const LIGHTHOUSE_URL = "https://simple-lighthouse.brale-net.workers.dev";

const factoryAbi = parseAbi([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

async function main() {
  console.log("🤖 Simple Agent Self-Onboarding\n");

  // Step 1: Generate key
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const eoa = account.address;
  console.log(`✅ Generated EOA: ${eoa}`);

  // Step 2: Derive Radius SimpleAccount
  const client = createPublicClient({ transport: http(RADIUS_RPC) });
  const radius = (await client.readContract({
    address: FACTORY,
    abi: factoryAbi,
    functionName: "getAddress",
    args: [eoa, 0n],
  })) as Hex;
  console.log(`✅ Radius SA:  ${radius}`);

  // Step 3: Request lighthouse funding
  console.log("\n📡 Requesting lighthouse funding...");
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/fund`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: eoa }),
    });
    const body = (await res.json()) as { ok: boolean; txHash?: string; reason?: string };
    if (body.ok) {
      console.log(`✅ Funded! tx: ${body.txHash}`);
    } else if (body.reason === "already_funded") {
      console.log("ℹ️  Already funded (lighthouse dedup)");
    } else {
      console.warn(`⚠️  Lighthouse declined: ${body.reason}`);
    }
  } catch (e) {
    console.warn(`⚠️  Lighthouse unreachable: ${(e as Error).message?.slice(0, 80)}`);
  }

  // Step 4: Print credentials
  console.log("\n" + "─".repeat(60));
  console.log("AGENT CREDENTIALS (paste into agent context)");
  console.log("─".repeat(60));
  console.log(JSON.stringify(
    {
      privateKey,
      eoa,
      radius,
      chain: { id: 723487, rpc: RADIUS_RPC },
      relay: "https://simple-relay.brale-net.workers.dev/rpc/radius",
      sbc: "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb",
      entryPoint: "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F",
      factory: FACTORY,
      directory: "https://simple-directory.brale-net.workers.dev",
      lighthouse: LIGHTHOUSE_URL,
    },
    null,
    2,
  ));
  console.log("─".repeat(60));
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
