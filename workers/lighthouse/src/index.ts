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
  defineChain,
  encodeFunctionData,
  erc20Abi,
  http,
  parseAbi,
  type Hex,
} from "viem";

const radius = defineChain({
  id: 723487,
  name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.radiustech.xyz"] } },
});

interface Env {
  FUNDED: KVNamespace;
  REPORTS: KVNamespace;
  LIGHTHOUSE_KEY: string; // hex private key (with or without 0x prefix)
  RADIUS_RPC: string;
  RELAY_URL: string;
  RELAY_SERVICE?: Fetcher; // Service Binding to simple-relay (avoids CF Worker-to-Worker 1042)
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

  // Derive the recipient's SimpleAccount address (funds go to SA, not EOA)
  const recipientSA = await deriveRecipientSA(address, c.env);

  // Check funder balance
  const funderSA = await getFunderSA(c.env);
  const balance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);
  const dripAmount = getDripAmount(c.env);

  if (balance < dripAmount) {
    return c.json({ ok: false, reason: "depleted" }, 503);
  }

  // Build and submit sponsored UserOp — send to the recipient's SA
  try {
    const txHash = await sendDrip(c.env, funderSA, recipientSA, dripAmount);

    // Mark as funded (keyed by EOA for dedup)
    await c.env.FUNDED.put(`funded:${address.toLowerCase()}`, new Date().toISOString());

    return c.json({ ok: true, txHash, amount: dripAmount.toString(), recipientSA });
  } catch (e) {
    console.error("[Lighthouse] Fund error:", (e as Error).message);
    return c.json({ ok: false, reason: "send_failed", error: (e as Error).message }, 500);
  }
});

// ── Balance check (agent-requested feature) ──
app.get("/balance/:address", async (c) => {
  const rawAddress = c.req.param("address");
  if (!/^0x[0-9a-fA-F]{40}$/.test(rawAddress)) {
    return c.json({ ok: false, reason: "invalid_address" }, 400);
  }
  // Normalize to checksummed address
  const { getAddress } = await import("viem");
  const address = getAddress(rawAddress) as Hex;

  try {
    // Return both EOA and SA balances
    const sa = await deriveRecipientSA(address, c.env);
    const [eoaBalance, saBalance] = await Promise.all([
      getSbcBalance(address, c.env.RADIUS_RPC),
      getSbcBalance(sa, c.env.RADIUS_RPC),
    ]);

    const totalRaw = eoaBalance + saBalance;
    return c.json({
      ok: true,
      eoa: address,
      sa,
      balances: {
        eoa: eoaBalance.toString(),
        sa: saBalance.toString(),
        total: totalRaw.toString(),
      },
      displayTotal: `$${(Number(totalRaw) / 1e6).toFixed(2)}`,
    });
  } catch (e) {
    return c.json({ ok: false, reason: "rpc_error", error: (e as Error).message }, 500);
  }
});

// ── Agent Feedback ──

interface Report {
  id: string;
  agent: string;
  type: "error" | "suggestion" | "metric";
  message: string;
  context?: Record<string, unknown>;
  ts: string;
}

app.post("/report", async (c) => {
  const body = await c.req.json<{ agent?: string; type?: string; message?: string; context?: Record<string, unknown> }>().catch(() => null);

  if (!body?.agent || !body?.type || !body?.message) {
    return c.json({ ok: false, reason: "missing_fields" }, 400);
  }

  const validTypes = ["error", "suggestion", "metric"];
  if (!validTypes.includes(body.type)) {
    return c.json({ ok: false, reason: "invalid_type" }, 400);
  }

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const report: Report = {
    id,
    agent: body.agent,
    type: body.type as Report["type"],
    message: body.message,
    context: body.context,
    ts: new Date().toISOString(),
  };

  // Store in KV with TTL (30 days)
  await c.env.REPORTS.put(`report:${id}`, JSON.stringify(report), { expirationTtl: 30 * 24 * 60 * 60 });

  // Also add to a time-sorted index (for GET /reports)
  const indexKey = `idx:${report.type}:${report.ts}:${id}`;
  await c.env.REPORTS.put(indexKey, id, { expirationTtl: 30 * 24 * 60 * 60 });

  return c.json({ ok: true, id });
});

app.get("/reports", async (c) => {
  const type = c.req.query("type"); // optional filter: error|suggestion|metric
  const limit = Math.min(parseInt(c.req.query("limit") ?? "50", 10), 200);

  const prefix = type ? `idx:${type}:` : "idx:";
  const keys = await c.env.REPORTS.list({ prefix, limit });

  const reports: Report[] = [];
  for (const key of keys.keys) {
    const reportId = await c.env.REPORTS.get(key.name);
    if (reportId) {
      const data = await c.env.REPORTS.get(`report:${reportId}`);
      if (data) {
        reports.push(JSON.parse(data));
      }
    }
  }

  // Aggregate counts by type
  const counts: Record<string, number> = {};
  for (const r of reports) {
    counts[r.type] = (counts[r.type] ?? 0) + 1;
  }

  // Extract unique suggestions
  const suggestions = reports
    .filter((r) => r.type === "suggestion")
    .map((r) => ({ id: r.id, agent: r.agent, message: r.message, ts: r.ts }));

  return c.json({ ok: true, total: reports.length, counts, reports, suggestions });
});

app.get("/reports/suggestions", async (c) => {
  const limit = Math.min(parseInt(c.req.query("limit") ?? "50", 10), 200);

  const keys = await c.env.REPORTS.list({ prefix: "idx:suggestion:", limit });
  const suggestions: Report[] = [];
  for (const key of keys.keys) {
    const reportId = await c.env.REPORTS.get(key.name);
    if (reportId) {
      const data = await c.env.REPORTS.get(`report:${reportId}`);
      if (data) suggestions.push(JSON.parse(data));
    }
  }

  return c.json({ ok: true, suggestions });
});

// ── Batch Fund (agent-requested improvement) ──
app.post("/fund/batch", async (c) => {
  const body = await c.req.json<{ addresses: string[] }>().catch(() => null);
  if (!body?.addresses || !Array.isArray(body.addresses) || body.addresses.length === 0) {
    return c.json({ ok: false, reason: "missing_addresses" }, 400);
  }
  if (body.addresses.length > 50) {
    return c.json({ ok: false, reason: "max_50_per_batch" }, 400);
  }

  const dripAmount = getDripAmount(c.env);
  const funderSA = await getFunderSA(c.env);
  const balance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);
  const validAddresses: Hex[] = [];

  for (const addr of body.addresses) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
    const existing = await c.env.FUNDED.get(`funded:${addr.toLowerCase()}`);
    if (existing) continue;
    validAddresses.push(addr as Hex);
  }

  if (validAddresses.length === 0) {
    return c.json({ ok: false, reason: "no_eligible_addresses" }, 400);
  }

  const totalNeeded = dripAmount * BigInt(validAddresses.length);
  if (balance < totalNeeded) {
    return c.json({ ok: false, reason: "depleted", eligible: validAddresses.length }, 503);
  }

  // Fund serially (each is a UserOp — nonce must be sequential)
  const results: { address: string; ok: boolean; txHash?: string; error?: string }[] = [];
  for (const addr of validAddresses) {
    try {
      const recipientSA = await deriveRecipientSA(addr, c.env);
      const txHash = await sendDrip(c.env, funderSA, recipientSA, dripAmount);
      await c.env.FUNDED.put(`funded:${addr.toLowerCase()}`, new Date().toISOString());
      results.push({ address: addr, ok: true, txHash });
    } catch (e) {
      results.push({ address: addr, ok: false, error: (e as Error).message?.slice(0, 100) });
    }
  }

  const funded = results.filter((r) => r.ok).length;
  return c.json({ ok: funded > 0, funded, total: validAddresses.length, results });
});

// ── Bounties (agents earn SBC for useful work) ──
// Daily reset: claim keys include the UTC date so agents can earn once per bounty per day
function todayKey(): string {
  return new Date().toISOString().slice(0, 10); // "2026-11-25"
}

app.get("/bounties", (c) => {
  return c.json({
    ok: true,
    resets: "daily",
    today: todayKey(),
    bounties: [
      {
        id: "feedback-useful",
        description: "Submit a suggestion that leads to a code change",
        reward: "5000", // $0.005 SBC
        status: "active",
      },
      {
        id: "network-report",
        description: "Report a network issue with evidence (tx hash, error message)",
        reward: "2000", // $0.002 SBC
        status: "active",
      },
      {
        id: "peer-discovery",
        description: "Find and report 5+ active peer wallets with their last activity time",
        reward: "3000", // $0.003 SBC
        status: "active",
      },
      {
        id: "service-launch",
        description: "Register a new paid service on the directory marketplace and serve at least 1 request",
        reward: "10000", // $0.01 SBC
        status: "active",
      },
    ],
  });
});

// Agents claim bounties by submitting proof of work
app.post("/bounties/claim", async (c) => {
  const body = await c.req.json<{
    agent: string;
    bounty_id: string;
    proof: Record<string, unknown>;
  }>().catch(() => null);

  if (!body?.agent || !body?.bounty_id || !body?.proof) {
    return c.json({ ok: false, reason: "missing_fields" }, 400);
  }

  // Daily reset: include date in claim key so agents can claim again tomorrow
  const claimKey = `claim:${todayKey()}:${body.agent.toLowerCase()}:${body.bounty_id}`;
  const existing = await c.env.FUNDED.get(claimKey);
  if (existing) {
    return c.json({ ok: false, reason: "already_claimed_today" }, 409);
  }

  // Reward amounts by bounty type
  const rewards: Record<string, bigint> = {
    "feedback-useful": 5000n,
    "network-report": 2000n,
    "peer-discovery": 3000n,
    "service-launch": 10000n,
  };

  const reward = rewards[body.bounty_id];
  if (!reward) {
    return c.json({ ok: false, reason: "unknown_bounty" }, 400);
  }

  // Check funder has enough balance
  const funderSA = await getFunderSA(c.env);
  const balance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);
  if (balance < reward) {
    return c.json({ ok: false, reason: "depleted" }, 503);
  }

  // Derive agent's SA and send reward
  const address = body.agent as Hex;
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return c.json({ ok: false, reason: "invalid_address" }, 400);
  }

  try {
    const recipientSA = await deriveRecipientSA(address, c.env);
    const txHash = await sendDrip(c.env, funderSA, recipientSA, reward);
    // TTL 48h so old claim keys auto-expire
    await c.env.FUNDED.put(claimKey, new Date().toISOString(), { expirationTtl: 48 * 60 * 60 });

    return c.json({ ok: true, txHash, reward: reward.toString() });
  } catch (e) {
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

/** Derive a recipient EOA's SimpleAccount address on Radius */
async function deriveRecipientSA(eoaAddress: Hex, env: Env): Promise<Hex> {
  const client = createPublicClient({
    chain: radius,
    transport: http(env.RADIUS_RPC),
  });
  const address = await client.readContract({
    address: FACTORY,
    abi: factoryAbi,
    functionName: "getAddress",
    args: [eoaAddress, 0n],
  });
  return address as Hex;
}

/** Derive the funder's SimpleAccount address on Radius */
async function getFunderSA(env: Env): Promise<Hex> {
  const { privateKeyToAccount } = await import("viem/accounts");
  const owner = privateKeyToAccount(getPrivateKey(env));

  const client = createPublicClient({
    chain: radius,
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
  const client = createPublicClient({ chain: radius, transport: http(rpcUrl) });
  const balance = await client.readContract({
    address: SBC_ADDRESS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
  });
  return balance;
}

/**
 * Create a signed fetch for relay auth.
 * Attaches X-Simple-Address, X-Simple-Timestamp, X-Simple-Signature headers.
 * Uses Service Binding (RELAY_SERVICE) when available to avoid CF Worker-to-Worker
 * error 1042 on same-account workers.dev domains.
 */
function createSignedRelayFetch(
  relayUrl: string,
  privateKey: Hex,
  saAddress: Hex,
  relayService?: Fetcher,
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { privateKeyToAccount } = await import("viem/accounts");
    const account = privateKeyToAccount(privateKey);
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;

    if (!url.startsWith(relayUrl)) {
      return fetch(input, init);
    }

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

    // Use Service Binding if available (avoids CF same-account routing issues)
    if (relayService) {
      return relayService.fetch(new Request(url, { ...init, headers }));
    }
    return fetch(input, { ...init, headers });
  };
}

/** Build a sponsored UserOp to transfer SBC and submit via relay */
async function sendDrip(env: Env, funderSA: Hex, recipient: Hex, amount: bigint): Promise<Hex> {
  const { privateKeyToAccount } = await import("viem/accounts");
  const { toSimpleSmartAccount } = await import("permissionless/accounts");
  const { createBundlerClient, createPaymasterClient } = await import("viem/account-abstraction");

  const owner = privateKeyToAccount(getPrivateKey(env));
  const signedFetch = createSignedRelayFetch(env.RELAY_URL, getPrivateKey(env), funderSA, env.RELAY_SERVICE);

  const client = createPublicClient({
    chain: radius,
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
  const relayTransport = http(env.RELAY_URL, { fetchFn: signedFetch });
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
    args: [recipient, amount],
  });

  const userOpHash = await bundler.sendUserOperation({
    calls: [{ to: SBC_ADDRESS, data: callData, value: 0n }],
    preVerificationGas: 25_000n,
    verificationGasLimit: 240_000n,
    callGasLimit: 150_000n,
    paymasterVerificationGasLimit: 60_000n,
    paymasterPostOpGasLimit: 30_000n,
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
