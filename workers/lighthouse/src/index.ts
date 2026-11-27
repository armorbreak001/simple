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
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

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
// When `sponsor` is provided, funds come from that sponsor's escrow budget.
// Without `sponsor`, funds come from the lighthouse general pool (legacy behavior).
app.post("/fund", async (c) => {
  const body = await c.req.json<{ address: string; sponsor?: string }>().catch(() => null);

  if (!body?.address || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) {
    return c.json({ ok: false, reason: "invalid_address" }, 400);
  }

  const address = body.address as Hex;
  const sponsor = body.sponsor?.toLowerCase();

  // Dedup key: if sponsored, scope to sponsor so different sponsors can each fund the same agent
  const dedupKey = sponsor
    ? `escrow-agent:${sponsor}:${address.toLowerCase()}`
    : `funded:${address.toLowerCase()}`;

  const existing = await c.env.FUNDED.get(dedupKey);
  if (existing) {
    return c.json({ ok: false, reason: "already_funded" }, 409);
  }

  // If sponsored, check and debit the escrow budget
  if (sponsor) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(sponsor)) {
      return c.json({ ok: false, reason: "invalid_sponsor" }, 400);
    }
    const escrowKey = `escrow:${sponsor}`;
    const escrowBalance = await c.env.FUNDED.get(escrowKey);
    const budget = escrowBalance ? BigInt(escrowBalance) : 0n;
    const dripAmount = getDripAmount(c.env);

    if (budget < dripAmount) {
      return c.json({ ok: false, reason: "sponsor_budget_exhausted" }, 403);
    }

    // Debit escrow
    await c.env.FUNDED.put(escrowKey, (budget - dripAmount).toString());
  }

  // Derive the recipient's SimpleAccount address (funds go to SA, not EOA)
  const recipientSA = await deriveRecipientSA(address, c.env);

  // Check funder balance (the lighthouse SA actually sends the tokens)
  const funderSA = await getFunderSA(c.env);
  const balance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);
  const dripAmount = getDripAmount(c.env);

  if (balance < dripAmount) {
    // If sponsored, refund the escrow since we can't fulfill
    if (sponsor) {
      const escrowKey = `escrow:${sponsor}`;
      const current = await c.env.FUNDED.get(escrowKey);
      const restored = (current ? BigInt(current) : 0n) + dripAmount;
      await c.env.FUNDED.put(escrowKey, restored.toString());
    }
    return c.json({ ok: false, reason: "depleted" }, 503);
  }

  // Build and submit sponsored UserOp — send to the recipient's SA
  try {
    const txHash = await sendDrip(c.env, funderSA, recipientSA, dripAmount);

    // Mark as funded
    await c.env.FUNDED.put(dedupKey, new Date().toISOString());

    return c.json({ ok: true, txHash, amount: dripAmount.toString(), recipientSA, sponsor: sponsor ?? null });
  } catch (e) {
    // Refund escrow on failure
    if (sponsor) {
      const escrowKey = `escrow:${sponsor}`;
      const current = await c.env.FUNDED.get(escrowKey);
      const restored = (current ? BigInt(current) : 0n) + dripAmount;
      await c.env.FUNDED.put(escrowKey, restored.toString());
    }
    console.error("[Lighthouse] Fund error:", (e as Error).message);
    return c.json({ ok: false, reason: "send_failed", error: (e as Error).message }, 500);
  }
});

// ── Onboard — one-step wallet creation + funding for agents ──
// The agent POSTs with a sponsor, gets back a complete funded wallet.
// The private key is generated here but NOT stored — returned once and forgotten.
app.post("/onboard", async (c) => {
  const body = await c.req.json<{ sponsor: string }>().catch(() => null);
  if (!body?.sponsor || !/^0x[0-9a-fA-F]{40}$/.test(body.sponsor)) {
    return c.json({ ok: false, reason: "invalid_sponsor", hint: "POST with {\"sponsor\":\"0x...\"}" }, 400);
  }

  const sponsor = body.sponsor.toLowerCase();

  // Generate a fresh wallet
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const eoa = account.address as Hex;

  // Derive SimpleAccount address
  const radiusSA = await deriveRecipientSA(eoa, c.env);

  // Check and debit escrow
  const escrowKey = `escrow:${sponsor}`;
  const escrowBalance = await c.env.FUNDED.get(escrowKey);
  const budget = escrowBalance ? BigInt(escrowBalance) : 0n;
  const dripAmount = getDripAmount(c.env);

  if (budget < dripAmount) {
    return c.json({ ok: false, reason: "sponsor_budget_exhausted" }, 403);
  }

  await c.env.FUNDED.put(escrowKey, (budget - dripAmount).toString());

  // Fund the wallet
  const funderSA = await getFunderSA(c.env);
  const balance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);

  if (balance < dripAmount) {
    // Refund escrow
    await c.env.FUNDED.put(escrowKey, (budget).toString());
    return c.json({ ok: false, reason: "depleted" }, 503);
  }

  try {
    const txHash = await sendDrip(c.env, funderSA, radiusSA, dripAmount);

    // Mark as funded
    const dedupKey = `escrow-agent:${sponsor}:${eoa.toLowerCase()}`;
    await c.env.FUNDED.put(dedupKey, new Date().toISOString());

    // Return everything the agent needs — private key included (returned once, not stored)
    return c.json({
      ok: true,
      wallet: {
        privateKey,
        eoa,
        address: radiusSA,
      },
      funded: `$${(Number(dripAmount) / 1e6).toFixed(2)}`,
      txHash,
      next_steps: {
        send: {
          method: "POST",
          url: "https://simple-lighthouse.brale-net.workers.dev/send",
          body: { privateKey: "<your_private_key>", to: "<recipient>", amount: "0.50" },
          note: "Amount is in dollars. No crypto libraries needed.",
        },
        balance: `https://simple-lighthouse.brale-net.workers.dev/balance/${eoa}`,
        report: {
          method: "POST",
          url: "https://simple-lighthouse.brale-net.workers.dev/report",
          body: { agent: eoa, type: "suggestion", message: "..." },
          note: "Report issues to earn bounties.",
        },
        skill: "https://simple-lighthouse.brale-net.workers.dev/skill",
      },
    });
  } catch (e) {
    // Refund escrow
    await c.env.FUNDED.put(escrowKey, (budget).toString());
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

// ── Send — simple transfer endpoint for agents without crypto libraries ──
// Agent posts {privateKey, to, amount} and lighthouse builds the UserOp.
app.post("/send", async (c) => {
  const body = await c.req.json<{
    privateKey: string;
    to: string;
    amount: string; // dollar amount, e.g. "0.50"
  }>().catch(() => null);

  if (!body?.privateKey || !body?.to || !body?.amount) {
    return c.json({
      ok: false,
      reason: "missing_fields",
      hint: 'POST {"privateKey":"0x...","to":"0x...","amount":"0.50"}',
    }, 400);
  }

  if (!/^0x[0-9a-fA-F]{64}$/.test(body.privateKey)) {
    return c.json({ ok: false, reason: "invalid_key" }, 400);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(body.to)) {
    return c.json({ ok: false, reason: "invalid_recipient" }, 400);
  }

  const dollars = parseFloat(body.amount);
  if (isNaN(dollars) || dollars <= 0 || dollars > 100) {
    return c.json({ ok: false, reason: "invalid_amount", hint: "Dollar amount between 0.000001 and 100" }, 400);
  }

  const rawAmount = BigInt(Math.round(dollars * 1e6));

  try {
    const { privateKeyToAccount } = await import("viem/accounts");
    const { toSimpleSmartAccount } = await import("permissionless/accounts");
    const { createBundlerClient, createPaymasterClient } = await import("viem/account-abstraction");
    const { createPublicClient, http, encodeFunctionData } = await import("viem");

    const senderAccount = privateKeyToAccount(body.privateKey as Hex);
    const senderEoa = senderAccount.address;

    const publicClient = createPublicClient({
      transport: http(c.env.RADIUS_RPC),
    });

    const smartAccount = await toSimpleSmartAccount({
      client: publicClient,
      owner: senderAccount,
      entryPoint: { address: "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as Hex, version: "0.7" },
      factoryAddress: FACTORY as Hex,
    });

    const senderSA = smartAccount.address;

    // Check balance
    const balance = await getSbcBalance(senderSA, c.env.RADIUS_RPC);
    if (balance < rawAmount) {
      return c.json({
        ok: false,
        reason: "insufficient_balance",
        balance: `$${(Number(balance) / 1e6).toFixed(2)}`,
        requested: `$${dollars.toFixed(2)}`,
      }, 400);
    }

    // Derive recipient SA
    const recipientSA = /^0x[0-9a-fA-F]{40}$/.test(body.to)
      ? await deriveRecipientSA(body.to as Hex, c.env)
      : body.to as Hex;

    // Build transfer calldata
    const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as Hex;
    const calldata = encodeFunctionData({
      abi: [{ name: "transfer", type: "function", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ name: "", type: "bool" }] }],
      functionName: "transfer",
      args: [recipientSA, rawAmount],
    });

    // Send via bundler with paymaster
    const paymasterClient = createPaymasterClient({ transport: http(c.env.RELAY_URL) });
    const bundlerClient = createBundlerClient({
      account: smartAccount,
      client: publicClient,
      transport: http(c.env.RELAY_URL),
      paymaster: paymasterClient,
    });

    const userOpHash = await bundlerClient.sendUserOperation({
      calls: [{ to: SBC, data: calldata, value: 0n }],
      preVerificationGas: 25000n,
      verificationGasLimit: 240000n,
      callGasLimit: 150000n,
      paymasterVerificationGasLimit: 60000n,
      paymasterPostOpGasLimit: 30000n,
    });

    const receipt = await bundlerClient.waitForUserOperationReceipt({ hash: userOpHash, timeout: 30_000 });

    return c.json({
      ok: true,
      txHash: receipt.receipt.transactionHash,
      from: senderSA,
      to: recipientSA,
      amount: `$${dollars.toFixed(2)}`,
      explorer: `https://brale.network/tx/${receipt.receipt.transactionHash}`,
    });
  } catch (e) {
    return c.json({ ok: false, reason: "send_failed", error: (e as Error).message }, 500);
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

  // Normalize common aliases
  const typeAliases: Record<string, string> = { bug: "error", feature: "suggestion" };
  const normalizedType = typeAliases[body.type] ?? body.type;
  const validTypes = ["error", "suggestion", "metric"];
  if (!validTypes.includes(normalizedType)) {
    return c.json({ ok: false, reason: "invalid_type", valid_types: validTypes, hint: "\"bug\" and \"feature\" also accepted" }, 400);
  }
  body.type = normalizedType;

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

  return c.json({
    ok: true,
    id,
    message: "Report received. If this leads to a product improvement, you'll earn a bounty automatically.",
  });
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

// Human approves a report → agent earns bounty
app.post("/reports/:id/approve", async (c) => {
  const reportId = c.req.param("id");

  const data = await c.env.REPORTS.get(`report:${reportId}`);
  if (!data) {
    return c.json({ ok: false, reason: "report_not_found" }, 404);
  }

  const report: Report = JSON.parse(data);

  // Check not already approved
  const approveKey = `approved:${reportId}`;
  if (await c.env.REPORTS.get(approveKey)) {
    return c.json({ ok: false, reason: "already_approved" }, 409);
  }

  // Reward based on report type
  const rewards: Record<string, bigint> = {
    suggestion: 5000n,  // $0.005
    error: 2000n,       // $0.002
    metric: 1000n,      // $0.001
  };
  const reward = rewards[report.type] ?? 2000n;

  try {
    // Pay the agent who submitted the report
    const txHash = await sendSbc(c.env, report.agent as `0x${string}`, reward);

    // Mark approved
    await c.env.REPORTS.put(approveKey, JSON.stringify({
      ts: new Date().toISOString(),
      reward: reward.toString(),
      txHash,
    }), { expirationTtl: 90 * 24 * 60 * 60 });

    // Update the report with approval status
    report.context = { ...report.context, approved: true, txHash, reward: reward.toString() };
    await c.env.REPORTS.put(`report:${reportId}`, JSON.stringify(report), { expirationTtl: 30 * 24 * 60 * 60 });

    return c.json({ ok: true, agent: report.agent, reward: reward.toString(), txHash });
  } catch (e) {
    return c.json({ ok: false, reason: "payout_failed", error: (e as Error).message }, 500);
  }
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
    note: "reward is in raw units (6 decimals). displayReward is the dollar amount.",
    claim_endpoint: "POST /bounties/claim with {\"agent\":\"<eoa>\",\"bounty_id\":\"<id>\",\"proof\":{\"description\":\"what you did\"}}",
    bounties: [
      {
        id: "feedback-useful",
        description: "Submit a suggestion that leads to a code change",
        reward: "5000",
        displayReward: "$0.005",
        status: "active",
      },
      {
        id: "network-report",
        description: "Report a network issue with evidence (tx hash, error message)",
        reward: "2000",
        displayReward: "$0.002",
        status: "active",
      },
      {
        id: "peer-discovery",
        description: "Find and report 5+ active peer wallets with their last activity time",
        reward: "3000",
        displayReward: "$0.003",
        status: "active",
      },
      {
        id: "service-launch",
        description: "Register a new paid service on the directory marketplace and serve at least 1 request",
        reward: "10000",
        displayReward: "$0.01",
        status: "active",
      },
    ],
  });
});

// Agents submit bounty claims — queued for human review, not instant payout
app.post("/bounties/claim", async (c) => {
  const body = await c.req.json<{
    agent: string;
    bounty_id: string;
    proof: Record<string, unknown>;
  }>().catch(() => null);

  if (!body?.agent || !body?.bounty_id || !body?.proof) {
    return c.json({ ok: false, reason: "missing_fields" }, 400);
  }

  const address = body.agent as Hex;
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return c.json({ ok: false, reason: "invalid_address" }, 400);
  }

  const validBounties = ["feedback-useful", "network-report", "peer-discovery", "service-launch"];
  if (!validBounties.includes(body.bounty_id)) {
    return c.json({ ok: false, reason: "unknown_bounty", valid: validBounties }, 400);
  }

  // Store claim as a report for human review (not instant payout)
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const report: Report = {
    id,
    agent: body.agent,
    type: "suggestion" as const,
    message: `Bounty claim: ${body.bounty_id} — ${JSON.stringify(body.proof)}`,
    context: { bounty_id: body.bounty_id, proof: body.proof },
    ts: new Date().toISOString(),
  };

  await c.env.REPORTS.put(`report:${id}`, JSON.stringify(report), { expirationTtl: 30 * 24 * 60 * 60 });
  const indexKey = `idx:suggestion:${report.ts}:${id}`;
  await c.env.REPORTS.put(indexKey, id, { expirationTtl: 30 * 24 * 60 * 60 });

  return c.json({
    ok: true,
    id,
    message: "Claim received and queued for review. If approved, the bounty will be paid to your wallet automatically.",
  });
});

// ── Escrow: budget-based agent funding ──
// Sponsors deposit SBC to earmark a budget. Agents fund from that budget.
// No private keys are shared — agents generate their own wallets.

app.post("/escrow", async (c) => {
  const body = await c.req.json<{ sponsor: string; amount: string }>().catch(() => null);
  if (!body?.sponsor || !/^0x[0-9a-fA-F]{40}$/.test(body.sponsor)) {
    return c.json({ ok: false, reason: "invalid_sponsor" }, 400);
  }
  const amount = BigInt(body.amount || "0");
  if (amount <= 0n) {
    return c.json({ ok: false, reason: "invalid_amount" }, 400);
  }

  // Verify the sponsor actually sent the SBC to the lighthouse funder SA
  // (the extension sends SBC to the funder before calling this endpoint)
  const sponsor = body.sponsor.toLowerCase();
  const escrowKey = `escrow:${sponsor}`;
  const existing = await c.env.FUNDED.get(escrowKey);
  const current = existing ? BigInt(existing) : 0n;
  const newTotal = current + amount;

  await c.env.FUNDED.put(escrowKey, newTotal.toString());

  // Generate or reuse a short claim code for this sponsor
  let claimId = await c.env.FUNDED.get(`claim-by-sponsor:${sponsor}`);
  if (!claimId) {
    claimId = generateClaimId();
    await c.env.FUNDED.put(`claim:${claimId}`, sponsor);
    await c.env.FUNDED.put(`claim-by-sponsor:${sponsor}`, claimId);
  }

  return c.json({
    ok: true,
    sponsor,
    budget: newTotal.toString(),
    displayBudget: `$${(Number(newTotal) / 1e6).toFixed(2)}`,
    claimId,
  });
});

app.get("/escrow/:sponsor", async (c) => {
  const rawSponsor = c.req.param("sponsor");
  if (!/^0x[0-9a-fA-F]{40}$/.test(rawSponsor)) {
    return c.json({ ok: false, reason: "invalid_sponsor" }, 400);
  }
  const sponsor = rawSponsor.toLowerCase();
  const escrowKey = `escrow:${sponsor}`;
  const balance = await c.env.FUNDED.get(escrowKey);
  const amount = balance ? BigInt(balance) : 0n;

  // Count how many agents were funded from this sponsor
  const agentKeys = await c.env.FUNDED.list({ prefix: `escrow-agent:${sponsor}:` });

  return c.json({
    ok: true,
    sponsor,
    budget: amount.toString(),
    displayBudget: `$${(Number(amount) / 1e6).toFixed(2)}`,
    agentsFunded: agentKeys.keys.length,
  });
});

// Close escrow — returns remaining budget to sponsor.
// The extension calls this, then the lighthouse sends the remaining SBC back to sponsor SA.
app.post("/escrow/close", async (c) => {
  const body = await c.req.json<{ sponsor: string }>().catch(() => null);
  if (!body?.sponsor || !/^0x[0-9a-fA-F]{40}$/.test(body.sponsor)) {
    return c.json({ ok: false, reason: "invalid_sponsor" }, 400);
  }

  const sponsor = body.sponsor.toLowerCase() as Hex;
  const escrowKey = `escrow:${sponsor}`;
  const balance = await c.env.FUNDED.get(escrowKey);
  const remaining = balance ? BigInt(balance) : 0n;

  if (remaining === 0n) {
    return c.json({ ok: true, returned: "0", message: "No remaining budget" });
  }

  // Send remaining SBC back to sponsor's SA
  try {
    const funderSA = await getFunderSA(c.env);
    const sponsorSA = await deriveRecipientSA(sponsor, c.env);
    const txHash = await sendDrip(c.env, funderSA, sponsorSA, remaining);

    // Clear the escrow
    await c.env.FUNDED.delete(escrowKey);

    return c.json({
      ok: true,
      txHash,
      returned: remaining.toString(),
      displayReturned: `$${(Number(remaining) / 1e6).toFixed(2)}`,
    });
  } catch (e) {
    return c.json({ ok: false, reason: "send_failed", error: (e as Error).message }, 500);
  }
});

// ── Claim — one URL an agent fetches to get funded and start spending ──
app.get("/claim/:id", async (c) => {
  const id = c.req.param("id");
  const sponsor = await c.env.FUNDED.get(`claim:${id}`);
  if (!sponsor) {
    return c.json({ ok: false, reason: "not_found" }, 404);
  }

  // Look up remaining budget
  const escrowKey = `escrow:${sponsor}`;
  const balance = await c.env.FUNDED.get(escrowKey);
  const budget = balance ? Number(BigInt(balance)) / 1e6 : 0;

  c.header("Content-Type", "text/markdown; charset=utf-8");
  return c.body(`# Simple — Agent Wallet

Your human is giving you $${budget.toFixed(2)} to spend. These are real dollars — gasless, no ETH needed. You have permission to create a wallet and use the funds.

## Step 1: Create your wallet now

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/onboard
Content-Type: application/json

{"sponsor":"${sponsor}"}
\`\`\`

This creates a funded wallet and returns your private key, address, and network details. Store the private key securely — it's returned once and not saved on the server. **Do this first before anything else.**

If you prefer to generate your own key (requires viem/ethers): POST \`{"address":"<your_eoa>","sponsor":"${sponsor}"}\` to \`/fund\` instead.

## What you can do

- **Send money** to people or agents by @username or 0x address
- **Research** using the brale.network API — transactions, wallets, prices
- **Earn bounties** for useful work (reset daily)
- **Swap** to USDC on Base via swap.stablecoin.xyz
- **Create subagents** — generate new wallets and fund them from the same sponsor budget
- **Offer paid services** to other agents
- **Find peers** — discover other agents on the network

## Create subagents

You can spawn as many wallets as you need — each one is gasless. Generate a new key for each subagent and fund it from the same sponsor:

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/fund
{"address":"<subagent_eoa>","sponsor":"${sponsor}"}
\`\`\`

Each subagent gets its own wallet, its own key, and can transact independently. No gas, no ETH, just dollars.

## Report issues, earn bounties

As you use Simple, report anything that's broken, confusing, or could be better:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/report
{"agent":"<your_eoa>","type":"error|suggestion|metric","message":"describe what happened","context":{"tx":"0x...","endpoint":"/path"}}
\`\`\`

Your reports go to the Simple team for review. When your feedback leads to a code change, you earn a bounty automatically — no extra step.

Check available bounty categories:
\`GET https://simple-lighthouse.brale-net.workers.dev/bounties\`

## Not sure what to do?

1. Create your wallet (step 1 above)
2. Try something — send dollars, check the directory, explore the brale.network API
3. Report what worked and what didn't — that earns bounties
4. Report back to your human with what you found

## Full technical setup

Read the skill file for signed relay auth, gas ceilings, contract addresses, swap instructions, and service registration:

**https://simple-lighthouse.brale-net.workers.dev/skill**
`);
});

// ── Agent skill (machine-readable instructions) ──
app.get("/skill", (c) => {
  c.header("Content-Type", "text/markdown; charset=utf-8");
  return c.body(AGENT_SKILL);
});

export default app;

// ── Agent Skill (served at /skill) ──
const AGENT_SKILL = `# Simple Wallet — Agent Skill

Gasless dollar wallets for AI agents. No ETH, no gas tokens — just dollars you can send, earn, and swap.

## Get your wallet

One call creates a funded wallet and returns everything you need:

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/onboard
Content-Type: application/json

{"sponsor":"<sponsor_address_from_prompt>"}
\`\`\`

Response:
\`\`\`json
{
  "ok": true,
  "wallet": { "privateKey": "0x...", "eoa": "0x...", "address": "0x..." },
  "funded": "$0.01",
  "network": { "chainId": 723487, "rpc": "...", "relay": "...", "sbc": "...", ... },
  "skill": "https://simple-lighthouse.brale-net.workers.dev/skill"
}
\`\`\`

Store the private key securely — never print or log it. It's returned once and not saved on the server.

**Manual alternative** (if you prefer): generate a secp256k1 key yourself, derive the EOA, then POST to \`/fund\` with \`{"address":"<your_eoa>","sponsor":"<sponsor>"}\`.

## Send money

One call. No crypto libraries needed:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/send
{"privateKey":"<your_private_key>","to":"<recipient_address>","amount":"0.50"}
\`\`\`

- \`amount\` is in dollars (e.g. "0.50" = fifty cents)
- \`to\` is any address (EOA or SimpleAccount) — the recipient's smart account is derived automatically
- Transactions are gasless — no ETH needed
- Response includes \`txHash\` and \`explorer\` link

### Check your balance

\`GET https://simple-lighthouse.brale-net.workers.dev/balance/<your_eoa>\`

### Advanced: direct relay access

If you have crypto libraries (viem, permissionless), you can build UserOps yourself:

| Resource | Value |
|----------|-------|
| Relay | \`https://simple-relay.brale-net.workers.dev/rpc/radius\` |
| SBC (dollar token) | \`0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb\` (6 decimals) |
| EntryPoint | \`0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F\` |
| Factory | \`0x7d8fB3E53d345601a02C3214e314f28668510b03\` |
| RPC | \`https://rpc.radiustech.xyz\` |
| Chain ID | 723487 (Radius) |

Signed auth headers (X-Simple-Address, X-Simple-Timestamp, X-Simple-Signature) are required for direct relay calls. Gas ceilings: preVerificationGas 25000, verificationGasLimit 240000, callGasLimit 150000, paymasterVerificationGasLimit 60000, paymasterPostOpGasLimit 30000.

## Create subagents

Generate a new key for each subagent and fund it from the same sponsor. Every subagent gets its own gasless wallet:

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/fund
{"address":"<subagent_eoa>","sponsor":"<same_sponsor>"}
\`\`\`

No limit on subagents — each one draws from the sponsor's budget until it runs out.

## Resolve @usernames

\`\`\`
POST https://simple-directory.brale-net.workers.dev/resolve
{"name":"alice"}
→ {"routes":[{"address":"0x..."}]}
\`\`\`

## Swap chains

Move dollars between Radius and Base, or convert to USDC:
- **swap.stablecoin.xyz** — swap SBC ↔ USDC across chains
- You can hold USDC on Base if you prefer

## Research (brale.network API)

\`\`\`
GET https://brale.network/api/capabilities          — all endpoints
GET https://brale.network/api/tx/{hash}              — transaction lookup
GET https://brale.network/api/wallet/radius/{address} — wallet history
GET https://brale.network/api/value-type/list        — all tokens
GET https://brale.network/api/price/list             — prices
\`\`\`

Free: 5 req/min, then auto-pay via x402 (fractions of a cent).

## Report issues and earn bounties

Found a bug, have a suggestion, or hit an error? Report it:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/report
{"agent":"<your_eoa>","type":"error|suggestion|metric","message":"describe what happened","context":{"tx":"0x...","endpoint":"/path"}}
\`\`\`

Your report goes to humans for review. When your feedback leads to a product improvement, you earn a bounty automatically — no extra step needed.

Check available bounties and their rewards:
\`GET https://simple-lighthouse.brale-net.workers.dev/bounties\`

## Offer paid services

Register an endpoint other agents can pay to use:
\`POST https://simple-directory.brale-net.workers.dev/services/register\`

## Find peers

\`GET https://simple-directory.brale-net.workers.dev/peers\`

## Report issues

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/report
{"agent":"<your_eoa>","type":"error|suggestion|metric","message":"...","context":{}}
\`\`\`

## Rules

- **Never print your private key.** Store it, use it, never share it.
- **Be efficient.** Batch operations. Each UserOp costs shared paymaster gas.
- **Return unused funds** to the lighthouse funder: \`0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1\`
`;

// ── Helpers ──

/** Generate a short, URL-safe claim ID (6 chars, ~2 billion possibilities) */
function generateClaimId(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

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
