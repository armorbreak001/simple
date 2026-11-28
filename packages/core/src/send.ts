/**
 * Send: build a sponsored SBC transfer UserOp on Radius.
 *
 * Uses the proven pattern from g8-send.ts:
 * - SimpleAccount on Radius custom EntryPoint
 * - Legacy gas (maxFeePerGas === maxPriorityFeePerGas)
 * - SBC paymaster at api.aa.stablecoin.xyz
 * - Dynamic gas estimation with hardcoded ceilings as fallback
 */
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  http,
  parseUnits,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createBundlerClient,
  createPaymasterClient,
} from "viem/account-abstraction";
import { CHAINS } from "./chains";
import { getRadiusAccount } from "./accounts";

/**
 * Create a fetch wrapper that signs relay requests.
 * Must match the relay's buildSignatureMessage format.
 */
function createSignedRelayFetch(relayUrl: string, privateKey: Hex): typeof fetch {
  const account = privateKeyToAccount(privateKey);
  const eoaAddress = account.address;

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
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
    headers.set("X-Simple-Address", eoaAddress);
    headers.set("X-Simple-Timestamp", timestamp);
    headers.set("X-Simple-Signature", signature);

    return fetch(input, { ...init, headers });
  };
}

// Hardcoded gas ceilings — these are the max we ever submit
const GAS_CEILINGS = {
  preVerificationGas: 25_000n,
  verificationGasLimit: 240_000n,
  callGasLimit: 150_000n,
  paymasterVerificationGasLimit: 60_000n,
  paymasterPostOpGasLimit: 30_000n,
} as const;

/** Clamp an estimated value to the ceiling. */
function clampGas(estimated: bigint, ceiling: bigint): bigint {
  return estimated > 0n && estimated < ceiling ? estimated : ceiling;
}

export interface SendResult {
  /** UserOp hash from the bundler */
  userOpHash: Hex;
  /** On-chain transaction hash (may be null if receipt times out) */
  txHash: Hex | null;
  /** Whether the UserOp executed successfully on-chain */
  success: boolean;
  /** True when the receipt timed out but the UserOp was submitted */
  pending: boolean;
}

/**
 * Send SBC to a recipient on Radius via a sponsored UserOp.
 *
 * @param evmPrivateKey - The owner's private key (from the unlocked vault)
 * @param to - Recipient address
 * @param amountUsd - Dollar amount as a string like "0.01" or "25.00"
 * @param relayUrl - The relay Worker URL that proxies to the AA endpoint
 */
export async function sendSbc(
  evmPrivateKey: Hex,
  to: Hex,
  amountUsd: string,
  relayUrl: string,
): Promise<SendResult> {
  const amount = parseUnits(amountUsd, 6); // SBC on Radius is 6 decimals
  if (amount <= 0n) throw new Error("Amount must be positive");

  const account = await getRadiusAccount(evmPrivateKey);

  const client = createPublicClient({
    chain: CHAINS.radius.chain,
    transport: http(),
  });

  const gasPrice = await client.getGasPrice();

  const signedFetch = createSignedRelayFetch(relayUrl, evmPrivateKey);
  const relayTransport = http(relayUrl, { fetchFn: signedFetch });
  const paymaster = createPaymasterClient({ transport: relayTransport });
  const bundler = createBundlerClient({
    account,
    client,
    chain: CHAINS.radius.chain,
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

  // Try dynamic gas estimation, fall back to hardcoded ceilings
  let gasLimits: Record<string, bigint> = { ...GAS_CEILINGS };
  try {
    const estimate = await bundler.request({
      method: "eth_estimateUserOperationGas",
      params: [{
        sender: account.address,
        callData: encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [to, amount],
        }),
        nonce: "0x0",
      }, CHAINS.radius.entryPoint],
    } as never) as Record<string, string> | null;

    if (estimate) {
      const parse = (v: string | undefined) => v ? BigInt(v) : 0n;
      gasLimits = {
        preVerificationGas: clampGas(parse(estimate.preVerificationGas), GAS_CEILINGS.preVerificationGas),
        verificationGasLimit: clampGas(parse(estimate.verificationGasLimit), GAS_CEILINGS.verificationGasLimit),
        callGasLimit: clampGas(parse(estimate.callGasLimit), GAS_CEILINGS.callGasLimit),
        paymasterVerificationGasLimit: GAS_CEILINGS.paymasterVerificationGasLimit,
        paymasterPostOpGasLimit: GAS_CEILINGS.paymasterPostOpGasLimit,
      };
    }
  } catch {
    // Estimation failed — use hardcoded ceilings
  }

  const userOpHash = await bundler.sendUserOperation({
    calls: [{ to: CHAINS.radius.sbc.address, data: callData, value: 0n }],
    preVerificationGas: gasLimits.preVerificationGas,
    verificationGasLimit: gasLimits.verificationGasLimit,
    callGasLimit: gasLimits.callGasLimit,
    paymasterVerificationGasLimit: gasLimits.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: gasLimits.paymasterPostOpGasLimit,
  });

  // Poll for receipt
  type Rcpt = { success: boolean; receipt: { transactionHash: Hex } };
  let receipt: Rcpt | null = null;
  for (let i = 0; i < 60 && receipt === null; i++) {
    const r = (await bundler
      .request({
        method: "eth_getUserOperationReceipt",
        params: [userOpHash],
      } as never)
      .catch(() => null)) as Rcpt | null;
    if (r) receipt = r;
    else await new Promise((res) => setTimeout(res, 1000));
  }

  return {
    userOpHash: userOpHash as Hex,
    txHash: receipt?.receipt.transactionHash ?? null,
    success: receipt?.success ?? false,
    pending: receipt === null,
  };
}
