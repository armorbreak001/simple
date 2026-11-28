/**
 * Sweep: move tokens from the Kernel smart account on Base to the EOA,
 * using the SBC paymaster via the relay Worker (no ETH needed).
 *
 * The relay at /rpc/base proxies to api.aa.stablecoin.xyz/rpc/v1/base/<key>,
 * keeping the API key server-side.
 */
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  http,
  type Hex,
} from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import {
  createBundlerClient,
  createPaymasterClient,
  entryPoint07Address,
} from "viem/account-abstraction";
import { toKernelSmartAccount } from "permissionless/accounts";
import { CHAINS } from "./chains";

export interface SweepResult {
  ok: boolean;
  userOpHash?: string;
  txHash?: string;
  error?: string;
  swept?: { symbol: string; amount: string }[];
}

/** Tokens on Base that should be swept */
const SWEEP_TOKENS = [
  { symbol: "USDC", address: CHAINS.base.usdc.address, decimals: CHAINS.base.usdc.decimals },
  { symbol: "SBC", address: CHAINS.base.sbc.address, decimals: CHAINS.base.sbc.decimals },
] as const;

/** Check if Kernel has any sweepable tokens on Base */
export async function getKernelBalance(kernelAddress: Hex): Promise<{
  tokens: { symbol: string; address: Hex; balance: bigint; decimals: number }[];
}> {
  const client = createPublicClient({
    chain: base,
    transport: http("https://mainnet.base.org"),
  });

  const results = await Promise.all(
    SWEEP_TOKENS.map(async (token) => {
      const balance = await client.readContract({
        address: token.address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [kernelAddress],
      });
      return { ...token, balance, address: token.address as Hex };
    }),
  );

  return {
    tokens: results.filter((t) => t.balance > 0n),
  };
}

/**
 * Sweep all tokens from the Kernel on Base to the EOA.
 * Uses the SBC paymaster via the relay — no ETH needed.
 *
 * @param evmPrivateKey - owner key (same key that owns the Kernel)
 * @param eoaAddress - destination EOA on Base
 * @param relayUrl - the relay Worker base URL
 * @param kernelAddress - the stored Kernel address (we pass it explicitly because
 *                        library upgrades can change the derived address)
 */
export async function sweepKernelToEoa(
  evmPrivateKey: Hex,
  eoaAddress: Hex,
  relayUrl: string,
  kernelAddress: Hex,
): Promise<SweepResult> {
  const owner = privateKeyToAccount(evmPrivateKey);
  const baseRpcUrl = `${relayUrl}/rpc/base`;

  const baseClient = createPublicClient({
    chain: base,
    transport: http("https://mainnet.base.org"),
  });

  // Pass the stored address so the account matches where funds actually are,
  // even if the library's default derivation has changed.
  const kernelAccount = await toKernelSmartAccount({
    client: baseClient,
    version: "0.3.1",
    owners: [owner],
    entryPoint: { address: entryPoint07Address, version: "0.7" },
    address: kernelAddress,
  });

  console.log("[Simple] Kernel address:", kernelAccount.address);

  const { tokens } = await getKernelBalance(kernelAccount.address);
  if (tokens.length === 0) {
    return { ok: true, swept: [] };
  }

  const calls = tokens.map((t) => ({
    to: t.address,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [eoaAddress, t.balance],
    }),
    value: 0n,
  }));

  console.log(
    "[Simple] Sweeping from Kernel:",
    tokens.map((t) => `${Number(t.balance) / 10 ** t.decimals} ${t.symbol}`),
  );

  try {
    const paymaster = createPaymasterClient({ transport: http(baseRpcUrl) });

    const bundler = createBundlerClient({
      account: kernelAccount,
      client: baseClient,
      chain: base,
      transport: http(baseRpcUrl),
      paymaster,
    });

    const userOpHash = await bundler.sendUserOperation({ calls });

    console.log("[Simple] Sweep UserOp hash:", userOpHash);

    const receipt = await bundler.waitForUserOperationReceipt({
      hash: userOpHash,
      pollingInterval: 200,
    });

    return {
      ok: receipt.success,
      userOpHash: userOpHash as string,
      txHash: receipt.receipt.transactionHash,
      swept: tokens.map((t) => ({
        symbol: t.symbol,
        amount: (Number(t.balance) / 10 ** t.decimals).toFixed(2),
      })),
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn("[Simple] Kernel sweep failed:", msg.slice(0, 300));
    return { ok: false, error: msg.slice(0, 200) };
  }
}
