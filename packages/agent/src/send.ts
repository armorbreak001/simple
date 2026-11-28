/**
 * Send SBC — single and batch transfers.
 *
 * Uses viem + permissionless internally. Callers just provide
 * credentials and destination(s).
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
import { createSignedFetch } from "./relay.js";
import { waitForReceipt } from "./receipts.js";
import { GAS_CEILINGS, SBC, ENTRY_POINT } from "./constants.js";
import type { AgentCredentials, SendResult, BatchSendResult } from "./types.js";

/**
 * Build a bundler client for the given credentials.
 * Shared by sendSbc() and sendBatch().
 */
async function makeBundler(creds: AgentCredentials) {
  const chain = defineChain({
    id: creds.chain.id,
    name: "Radius",
    nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
    rpcUrls: { default: { http: [creds.chain.rpc] } },
  });

  const owner = privateKeyToAccount(creds.privateKey);
  const client = createPublicClient({ chain, transport: http(creds.chain.rpc) });

  const account = await toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: ENTRY_POINT, version: "0.7" },
    factoryAddress: creds.factory,
    address: creds.smartAccount,
  });

  const signedFetch = createSignedFetch(creds.relay, creds.privateKey, creds.smartAccount);
  const relayTransport = http(creds.relay, { fetchFn: signedFetch });
  const gasPrice = await client.getGasPrice();

  const bundler = createBundlerClient({
    account,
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

  return { bundler, signedFetch };
}

/**
 * Send SBC to a single recipient.
 *
 * @param creds - Agent wallet credentials
 * @param to - Recipient SA address (hex)
 * @param amount - Amount in micro-units (bigint, 6 decimals)
 * @param awaitReceipt - Whether to poll for confirmation (default true)
 */
export async function sendSbc(
  creds: AgentCredentials,
  to: Hex,
  amount: bigint,
  awaitReceipt: boolean = true,
): Promise<SendResult> {
  const { bundler, signedFetch } = await makeBundler(creds);

  const callData = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [to, amount],
  });

  const userOpHash = await bundler.sendUserOperation({
    calls: [{ to: SBC, data: callData, value: 0n }],
    ...GAS_CEILINGS,
  });

  if (!awaitReceipt) {
    return { userOpHash: userOpHash as Hex, confirmed: false };
  }

  const receipt = await waitForReceipt(signedFetch, creds.relay, userOpHash);
  return {
    userOpHash: userOpHash as Hex,
    txHash: receipt.txHash,
    confirmed: receipt.success,
  };
}

/**
 * Send SBC to multiple recipients sequentially.
 *
 * Each recipient gets its own UserOp. For true batching (single UserOp
 * with executeBatch), use the lighthouse POST /fund/batch/self endpoint.
 */
export async function sendBatch(
  creds: AgentCredentials,
  recipients: { to: Hex; amount: bigint }[],
): Promise<BatchSendResult> {
  const results: BatchSendResult["results"] = [];
  let succeeded = 0;
  let failed = 0;

  for (const r of recipients) {
    try {
      const res = await sendSbc(creds, r.to, r.amount);
      results.push({
        to: r.to,
        ok: res.confirmed,
        userOpHash: res.userOpHash,
        txHash: res.txHash,
      });
      if (res.confirmed) succeeded++;
      else failed++;
    } catch (e) {
      results.push({
        to: r.to,
        ok: false,
        error: (e as Error).message,
      });
      failed++;
    }
  }

  return { results, succeeded, failed };
}
