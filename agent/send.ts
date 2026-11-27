#!/usr/bin/env npx tsx
/**
 * Agent Send — sends SBC to a recipient (address or @username).
 *
 * Loads the wallet from the agent's persistent store. Never reads
 * or prints private keys to stdout.
 *
 * Usage:
 *   npx tsx agent/send.ts --store <path> <recipient> <amount>
 *
 * Examples:
 *   npx tsx agent/send.ts --store ./my-store @alice 0.01
 *   npx tsx agent/send.ts --store ./my-store 0x1234...5678 0.05
 */
import {
  createPublicClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  http,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { toSimpleSmartAccount } from "permissionless/accounts";
import {
  createBundlerClient,
  createPaymasterClient,
} from "viem/account-abstraction";
import { loadWallet, type AgentCredentials } from "./lib/agent-wallet";
import { createSignedRelayFetch } from "./lib/signed-fetch";

const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;

const GAS_CEILINGS = {
  preVerificationGas: 25_000n,
  verificationGasLimit: 240_000n,
  callGasLimit: 150_000n,
  paymasterVerificationGasLimit: 60_000n,
  paymasterPostOpGasLimit: 30_000n,
} as const;

function parseArgs(): { store: string; recipient: string; amount: string } {
  const args = process.argv.slice(2);
  let store = "";
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--store" && args[i + 1]) store = args[++i];
    else positional.push(args[i]);
  }

  if (!store || positional.length < 2) {
    console.error("Usage: npx tsx agent/send.ts --store <path> <recipient> <amount>");
    process.exit(1);
  }
  return { store, recipient: positional[0], amount: positional[1] };
}

async function resolveRecipient(to: string, directoryUrl: string): Promise<Hex> {
  if (to.startsWith("0x") && to.length === 42) return to as Hex;

  const name = to.startsWith("@") ? to.slice(1) : to;
  const res = await fetch(`${directoryUrl}/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });

  if (!res.ok) {
    const body = (await res.json()) as { detail?: string };
    throw new Error(`Directory: ${body.detail ?? res.statusText}`);
  }

  const data = (await res.json()) as { routes: { address: string }[] };
  if (!data.routes?.length) throw new Error("No routes for recipient");
  return data.routes[0].address as Hex;
}

async function main() {
  const { store, recipient, amount: amountStr } = parseArgs();

  const creds = loadWallet(store);
  if (!creds) {
    console.error("❌ No wallet found in store. Run onboard.ts first.");
    process.exit(1);
  }

  const amount = BigInt(Math.round(parseFloat(amountStr) * 1_000_000)); // 6 decimals
  console.log(`📤 Sending $${amountStr} to ${recipient}...`);

  const to = await resolveRecipient(recipient, creds.directory);
  if (to.toLowerCase() !== recipient.toLowerCase()) {
    console.log(`📍 Resolved to: ${to}`);
  }

  const owner = privateKeyToAccount(creds.privateKey);
  const chain = defineChain({
    id: creds.chain.id,
    name: "Radius",
    nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
    rpcUrls: { default: { http: [creds.chain.rpc] } },
  });
  const client = createPublicClient({ chain, transport: http(creds.chain.rpc) });

  const account = await toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: ENTRY_POINT, version: "0.7" },
    factoryAddress: creds.factory,
    address: creds.radius,
  });

  const signedFetch = createSignedRelayFetch(creds.relay, creds.privateKey, creds.radius);
  const relayTransport = http(creds.relay, { fetchFn: signedFetch });

  const gasPrice = await client.getGasPrice();
  const paymaster = createPaymasterClient({ transport: relayTransport });
  const bundler = createBundlerClient({
    account,
    client,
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
    ...GAS_CEILINGS,
  });

  console.log(`✅ UserOp submitted: ${userOpHash}`);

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

    if (r?.success) {
      console.log(`✅ Confirmed: ${r.receipt.transactionHash}`);
      return;
    }
    if (r && !r.success) {
      console.error("❌ UserOp reverted on-chain");
      process.exit(1);
    }
    await new Promise((res) => setTimeout(res, 1000));
  }

  console.log("⏳ Receipt timeout — tx may still confirm");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
