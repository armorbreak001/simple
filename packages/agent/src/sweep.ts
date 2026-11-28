/**
 * Sweep EOA balance to SA using EIP-3009 transferWithAuthorization.
 *
 * When the EOA holds SBC (e.g. from a direct on-chain transfer),
 * this builds a UserOp that calls SBC.transferWithAuthorization()
 * to move the tokens from the EOA into the SA — all in one gasless tx.
 */
import {
  createPublicClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  http,
  toHex,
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
import type { AgentCredentials, SweepResult } from "./types.js";

/** EIP-3009 transferWithAuthorization ABI */
const transferWithAuthorizationAbi = [
  {
    type: "function",
    name: "transferWithAuthorization",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
      { name: "v", type: "uint8" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

/**
 * Sweep all SBC from the EOA to the SA using EIP-3009.
 *
 * The agent signs a transferWithAuthorization off-chain, then wraps
 * it in a UserOp submitted through the relay (gasless).
 *
 * @param creds - Agent wallet credentials
 * @returns Sweep result with amount moved and confirmation status
 */
export async function sweepEoaToSa(
  creds: AgentCredentials,
): Promise<SweepResult> {
  const chain = defineChain({
    id: creds.chain.id,
    name: "Radius",
    nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
    rpcUrls: { default: { http: [creds.chain.rpc] } },
  });

  const owner = privateKeyToAccount(creds.privateKey);
  const client = createPublicClient({ chain, transport: http(creds.chain.rpc) });

  // Check EOA balance
  const eoaBalance = await client.readContract({
    address: SBC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [creds.eoa],
  });

  if (eoaBalance === 0n) {
    return { userOpHash: "0x" as Hex, amount: 0n, confirmed: true };
  }

  // Build EIP-3009 authorization — use cryptographically random nonce
  const nonceBytes = new Uint8Array(32);
  crypto.getRandomValues(nonceBytes);
  const nonce = toHex(nonceBytes) as Hex;
  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600); // 1 hour

  // EIP-712 typed data for transferWithAuthorization
  const signature = await owner.signTypedData({
    domain: {
      name: "Stable Coin",
      version: "1",
      chainId: BigInt(creds.chain.id),
      verifyingContract: SBC,
    },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: creds.eoa,
      to: creds.smartAccount,
      value: eoaBalance,
      validAfter,
      validBefore,
      nonce,
    },
  });

  // Extract v, r, s from signature
  const r = `0x${signature.slice(2, 66)}` as Hex;
  const s = `0x${signature.slice(66, 130)}` as Hex;
  const v = parseInt(signature.slice(130, 132), 16);

  // Build the calldata
  const callData = encodeFunctionData({
    abi: transferWithAuthorizationAbi,
    functionName: "transferWithAuthorization",
    args: [creds.eoa, creds.smartAccount, eoaBalance, validAfter, validBefore, nonce, v, r, s],
  });

  // Build and submit UserOp
  const account = await toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: ENTRY_POINT, version: "0.7" },
    factoryAddress: creds.factory,
    address: creds.smartAccount,
  });

  const signedFetch = createSignedFetch(creds.relay, creds.privateKey, creds.eoa);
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

  const userOpHash = await bundler.sendUserOperation({
    calls: [{ to: SBC, data: callData, value: 0n }],
    ...GAS_CEILINGS,
  });

  const receipt = await waitForReceipt(signedFetch, creds.relay, userOpHash);

  return {
    userOpHash: userOpHash as Hex,
    txHash: receipt.txHash,
    amount: eoaBalance,
    confirmed: receipt.success,
  };
}
