#!/usr/bin/env npx tsx
/**
 * Agent Send Script — sends SBC to a recipient (address or @username).
 *
 * Usage:
 *   npx tsx agent/send.ts <credentials.json> <recipient> <amount>
 *
 * Example:
 *   npx tsx agent/send.ts creds.json @alice 0.01
 *   npx tsx agent/send.ts creds.json 0x1234...5678 0.05
 */
import {
  createPublicClient,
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
import { readFileSync } from "node:fs";

const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;

interface Creds {
  privateKey: Hex;
  eoa: Hex;
  radius: Hex;
  chain: { id: number; rpc: string };
  relay: string;
  factory: string;
  directory: string;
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
  const [credsPath, recipient, amountStr] = process.argv.slice(2);
  if (!credsPath || !recipient || !amountStr) {
    console.error("Usage: npx tsx agent/send.ts <creds.json> <recipient> <amount>");
    process.exit(1);
  }

  const creds: Creds = JSON.parse(readFileSync(credsPath, "utf-8"));
  const amount = BigInt(Math.round(parseFloat(amountStr) * 1_000_000)); // 6 decimals

  console.log(`📤 Sending $${amountStr} SBC to ${recipient}...`);

  const to = await resolveRecipient(recipient, creds.directory);
  console.log(`📍 Resolved to: ${to}`);

  const owner = privateKeyToAccount(creds.privateKey);
  const client = createPublicClient({ transport: http(creds.chain.rpc) });

  const account = await toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: ENTRY_POINT, version: "0.7" },
    factoryAddress: creds.factory as Hex,
    address: creds.radius,
  });

  const gasPrice = await client.getGasPrice();
  const paymaster = createPaymasterClient({ transport: http(creds.relay) });
  const bundler = createBundlerClient({
    account,
    client,
    transport: http(creds.relay),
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
  });

  console.log(`✅ UserOp submitted: ${userOpHash}`);

  // Wait for receipt
  for (let i = 0; i < 30; i++) {
    const r = (await bundler
      .request({
        method: "eth_getUserOperationReceipt",
        params: [userOpHash],
      } as never)
      .catch(() => null)) as { success: boolean; receipt: { transactionHash: string } } | null;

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
