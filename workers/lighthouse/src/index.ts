/**
 * Simple Lighthouse — Auto-funder for new wallets.
 *
 * POST /fund  — sends DRIP_AMOUNT SBC to a new wallet address on Radius.
 * POST /report — agent feedback endpoint (Phase 3).
 * GET  /health — basic health check with funder balance.
 *
 * Uses the Radius paymaster for gasless distribution.
 * Self-healing: if funder balance is insufficient, refuses gracefully.
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  http,
  parseAbi,
  type Hex,
} from "viem";

interface Env {
  FUNDED: KVNamespace;
  LIGHTHOUSE_KEY: string; // hex private key (with or without 0x prefix)
  RADIUS_RPC: string;
  RELAY_URL: string;
  DRIP_AMOUNT?: string; // override via env var, default 110000 ($0.11 SBC, 6 decimals)
}

/** Default drip: $0.11 SBC (6 decimals) */
const DEFAULT_DRIP_AMOUNT = 110000n;

const SBC_ADDRESS = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as const;
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;

const factoryAbi = parseAbi([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

const app = new Hono<{ Bindings: Env }>();

app.use("*", cors());

// ── Health check ──
app.get("/health", async (c) => {
  try {
    const funderSA = await getFunderSA(c.env);
    const balance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);
    const dripAmount = getDripAmount(c.env);
    const canFund = balance >= dripAmount;
    return c.json({ ok: canFund, funderSA, balance: balance.toString(), dripAmount: dripAmount.toString() });
  } catch (e) {
    return c.json({ ok: false, error: (e as Error).message }, 500);
  }
});

// ── Fund ──
app.post("/fund", async (c) => {
  const body = await c.req.json<{ address: string }>().catch(() => null);

  if (!body?.address || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) {
    return c.json({ ok: false, reason: "invalid_address" }, 400);
  }

  const address = body.address as Hex;

  // Check if already funded (KV dedup)
  const existing = await c.env.FUNDED.get(`funded:${address.toLowerCase()}`);
  if (existing) {
    return c.json({ ok: false, reason: "already_funded" }, 409);
  }

  // Check funder balance
  const funderSA = await getFunderSA(c.env);
  const balance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);
  const dripAmount = getDripAmount(c.env);

  if (balance < dripAmount) {
    return c.json({ ok: false, reason: "depleted" }, 503);
  }

  // Build and submit sponsored UserOp
  try {
    const txHash = await sendDrip(c.env, funderSA, address, dripAmount);

    // Mark as funded
    await c.env.FUNDED.put(`funded:${address.toLowerCase()}`, new Date().toISOString());

    return c.json({ ok: true, txHash, amount: dripAmount.toString() });
  } catch (e) {
    console.error("[Lighthouse] Fund error:", (e as Error).message);
    return c.json({ ok: false, reason: "send_failed", error: (e as Error).message }, 500);
  }
});

export default app;

// ── Helpers ──

function getDripAmount(env: Env): bigint {
  if (env.DRIP_AMOUNT) {
    return BigInt(env.DRIP_AMOUNT);
  }
  return DEFAULT_DRIP_AMOUNT;
}

function getPrivateKey(env: Env): Hex {
  const key = env.LIGHTHOUSE_KEY;
  return (key.startsWith("0x") ? key : `0x${key}`) as Hex;
}

/** Derive the funder's SimpleAccount address on Radius */
async function getFunderSA(env: Env): Promise<Hex> {
  const { privateKeyToAccount } = await import("viem/accounts");
  const owner = privateKeyToAccount(getPrivateKey(env));

  const client = createPublicClient({
    transport: http(env.RADIUS_RPC),
  });

  const address = await client.readContract({
    address: FACTORY,
    abi: factoryAbi,
    functionName: "getAddress",
    args: [owner.address, 0n],
  });

  return address as Hex;
}

/** Read SBC balance for an address */
async function getSbcBalance(address: Hex, rpcUrl: string): Promise<bigint> {
  const client = createPublicClient({ transport: http(rpcUrl) });
  const balance = await client.readContract({
    address: SBC_ADDRESS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
  });
  return balance;
}

/** Build a sponsored UserOp to transfer SBC and submit via relay */
async function sendDrip(env: Env, funderSA: Hex, recipient: Hex, amount: bigint): Promise<Hex> {
  const { privateKeyToAccount } = await import("viem/accounts");
  const { toSimpleSmartAccount } = await import("permissionless/accounts");
  const { createBundlerClient, createPaymasterClient } = await import("viem/account-abstraction");

  const owner = privateKeyToAccount(getPrivateKey(env));

  const client = createPublicClient({
    transport: http(env.RADIUS_RPC),
  });

  const account = await toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: ENTRY_POINT, version: "0.7" },
    factoryAddress: FACTORY,
    address: funderSA,
  });

  const gasPrice = await client.getGasPrice();
  const paymaster = createPaymasterClient({ transport: http(env.RELAY_URL) });
  const bundler = createBundlerClient({
    account,
    client,
    transport: http(env.RELAY_URL),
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
    args: [recipient, amount],
  });

  const userOpHash = await bundler.sendUserOperation({
    calls: [{ to: SBC_ADDRESS, data: callData, value: 0n }],
  });

  // Poll for receipt (up to 30s)
  type Rcpt = { success: boolean; receipt: { transactionHash: Hex } };
  for (let i = 0; i < 30; i++) {
    const r = (await bundler
      .request({ method: "eth_getUserOperationReceipt", params: [userOpHash] } as never)
      .catch(() => null)) as Rcpt | null;
    if (r?.success) return r.receipt.transactionHash;
    if (r && !r.success) throw new Error("UserOp reverted on-chain");
    await new Promise((res) => setTimeout(res, 1000));
  }

  // Return the userOpHash even if receipt times out — the tx is submitted
  return userOpHash as Hex;
}
