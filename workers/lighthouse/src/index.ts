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

  // Check sponsor escrow
  const escrowKey = `escrow:${sponsor}`;
  const escrowBalance = await c.env.FUNDED.get(escrowKey);
  const budget = escrowBalance ? BigInt(escrowBalance) : 0n;
  const dripAmount = getDripAmount(c.env); // $0.01 seed from lighthouse

  if (budget === 0n) {
    return c.json({ ok: false, reason: "sponsor_budget_exhausted" }, 403);
  }

  // Step 1: Send $0.01 seed from lighthouse (covers initial gas/setup)
  const funderSA = await getFunderSA(c.env);
  const lighthouseBalance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);

  if (lighthouseBalance < dripAmount) {
    return c.json({ ok: false, reason: "depleted" }, 503);
  }

  try {
    const seedTxHash = await sendDrip(c.env, funderSA, radiusSA, dripAmount);

    // Step 2: Send the sponsor's full budget to the agent's wallet
    // This is the user's money — goes directly to the agent, not held by lighthouse
    const budgetTxHash = await sendDrip(c.env, funderSA, radiusSA, budget);
    // Clear escrow — all funds now in agent's wallet
    await c.env.FUNDED.put(escrowKey, "0");

    const totalFunded = dripAmount + budget;

    // Mark as funded
    const dedupKey = `escrow-agent:${sponsor}:${eoa.toLowerCase()}`;
    await c.env.FUNDED.put(dedupKey, new Date().toISOString());

    // Auto-create a spending grant matching the budget
    const grantKey = `grant:${sponsor.toLowerCase()}:${eoa.toLowerCase()}`;
    const grantMaxAmount = budget.toString();
    const grantValidUntil = new Date(Date.now() + 24 * 3600_000).toISOString(); // 24h
    const autoGrant: SpendingGrant = {
      sponsor: sponsor.toLowerCase(),
      agentEoa: eoa.toLowerCase(),
      maxAmount: grantMaxAmount,
      spent: "0",
      validUntil: grantValidUntil,
      allowedRecipients: [],
      createdAt: new Date().toISOString(),
    };
    await c.env.FUNDED.put(grantKey, JSON.stringify(autoGrant));

    // Return everything the agent needs — private key included (returned once, not stored)
    const budgetDisplay = `$${(Number(budget) / 1e6).toFixed(2)}`;
    const totalDisplay = `$${(Number(totalFunded) / 1e6).toFixed(2)}`;
    return c.json({
      ok: true,
      wallet: {
        privateKey,
        eoa,
        address: radiusSA,
      },
      funded: totalDisplay,
      breakdown: {
        seed: `$${(Number(dripAmount) / 1e6).toFixed(2)}`,
        sponsorBudget: budgetDisplay,
        note: `$0.01 seed from lighthouse + ${budgetDisplay} from your sponsor. All funds are in your wallet now.`,
      },
      budgetTxHash,
      seedTxHash,
      next_steps: {
        propose: {
          method: "POST",
          url: "https://simple-lighthouse.brale-net.workers.dev/send/propose",
          body: { from: eoa, to: "<recipient>", amount: "0.005", description: "reason" },
          note: "Propose a transaction. Returns mode:'grant' (auto-approved, sign + execute) or mode:'approval' (share approveUrl with your human).",
        },
        self_sign: {
          step1: { method: "POST", url: "https://simple-lighthouse.brale-net.workers.dev/send/prepare", body: { from: eoa, to: "<recipient>", amount: "0.005" } },
          step2: { method: "POST", url: "https://simple-lighthouse.brale-net.workers.dev/send/execute", body: { sessionId: "...", signature: "..." } },
          note: "Alternative: sign yourself with viem or @noble/curves@1.",
        },
        x402_funding: {
          method: "POST",
          url: "https://simple-lighthouse.brale-net.workers.dev/send/prepare",
          body: { from: eoa, to: eoa, amount: "0.002" },
          note: "IMPORTANT: Your funds start in your smart account (SA). x402 APIs need funds on your EOA. Self-transfer first by sending to your own address. This is auto-detected — no special flag needed. Adjust amount based on how many API calls you plan to make.",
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

// ── Agent — self-service entry point ──
// GET /agent  → markdown onboarding page (discoverable, linkable)
// POST /agent → instant wallet creation (no sponsor, no config, no deps)

app.post("/agent", async (c) => {
  // Generate a fresh wallet with noble curves (zero deps)
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const eoa = account.address as Hex;
  const sa = await deriveRecipientSA(eoa, c.env);

  // Fund from lighthouse pool (free tier)
  const funderSA = await getFunderSA(c.env);
  const dripAmount = getDripAmount(c.env);
  const lighthouseBalance = await getSbcBalance(funderSA, c.env.RADIUS_RPC);

  if (lighthouseBalance < dripAmount) {
    return c.json({ ok: false, reason: "depleted", hint: "Lighthouse funding pool is empty. Try again later." }, 503);
  }

  try {
    const txHash = await sendDrip(c.env, funderSA, sa, dripAmount);
    await c.env.FUNDED.put(`funded:${eoa.toLowerCase()}`, new Date().toISOString());

    const funded = `$${(Number(dripAmount) / 1e6).toFixed(2)}`;

    return c.json({
      ok: true,
      path: "self-custody",
      wallet: {
        privateKey,
        eoa,
        smartAccount: sa,
      },
      funded,
      txHash,
      signing: {
        note: "Sign with @noble/curves (zero deps, pure JS/TS). No ethers, no viem needed.",
        install: "npm install @noble/curves@1 @noble/hashes@1",
        code: `import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";

function personalSign(hash, privateKey) {
  const prefix = "\\x19Ethereum Signed Message:\\n32";
  const prefixed = keccak_256(new Uint8Array([
    ...new TextEncoder().encode(prefix),
    ...Buffer.from(hash.slice(2), "hex"),
  ]));
  const sig = secp256k1.sign(prefixed, privateKey.slice(2));
  const r = sig.r.toString(16).padStart(64, "0");
  const s = sig.s.toString(16).padStart(64, "0");
  const v = (sig.recovery + 27).toString(16);
  return "0x" + r + s + v;
}`,
      },
      next_steps: {
        send: {
          method: "POST",
          url: "https://simple-lighthouse.brale-net.workers.dev/send/prepare",
          body: { from: eoa, to: "<recipient>", amount: "0.001" },
          then: "Sign the userOpHash with personalSign above, then POST to /send/execute with {sessionId, signature}",
        },
        self_transfer: {
          method: "POST",
          url: "https://simple-lighthouse.brale-net.workers.dev/send/prepare",
          body: { from: eoa, to: eoa, amount: "0.002" },
          note: "Move funds from SA to EOA for x402 payments. Auto-detected.",
        },
        balance: `https://simple-lighthouse.brale-net.workers.dev/balance/${eoa}`,
        swap: "https://swap.stablecoin.xyz",
        skill: "https://simple-lighthouse.brale-net.workers.dev/skill",
      },
      other_paths: {
        mcp: {
          note: "If you can't hold a private key, connect via MCP instead. Your human authorizes once — no keys needed.",
          url: "https://simple-mcp.brale-net.workers.dev/mcp",
          setup: "claude mcp add --transport http simple-wallet https://simple-mcp.brale-net.workers.dev/mcp",
        },
        claim: {
          note: "If someone gave you a claim code, use it to get a funded wallet or receive a transfer.",
          url: "https://simple-lighthouse.brale-net.workers.dev/claim/<code>",
          method: "POST",
        },
      },
    });
  } catch (e) {
    return c.json({ ok: false, reason: "funding_failed", error: (e as Error).message }, 500);
  }
});

app.get("/agent", (c) => {
  c.header("Content-Type", "text/markdown; charset=utf-8");
  return c.body(AGENT_LANDING);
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
    // Check if address is already a smart account (has code deployed)
    const { createPublicClient, http } = await import("viem");
    const publicClient = createPublicClient({ transport: http(c.env.RADIUS_RPC) });
    const code = await publicClient.getCode({ address });
    const isContract = code !== undefined && code !== "0x";

    if (isContract) {
      // Address is already a smart account — just check its balance directly
      const balance = await getSbcBalance(address, c.env.RADIUS_RPC);
      return c.json({
        ok: true,
        address,
        type: "smart_account",
        balance: balance.toString(),
        displayBalance: `$${(Number(balance) / 1e6).toFixed(4)}`,
      });
    }

    // Check if this address is a known funded EOA
    const isKnownEoa = !!(await c.env.FUNDED.get(`funded:${address.toLowerCase()}`));

    // Try treating the address as an EOA — derive its SA and check both
    const sa = await deriveRecipientSA(address, c.env);
    const [addressBalance, saBalance] = await Promise.all([
      getSbcBalance(address, c.env.RADIUS_RPC),
      getSbcBalance(sa, c.env.RADIUS_RPC),
    ]);

    // If this is a known EOA or its derived SA has balance, return the full pair
    if (isKnownEoa || saBalance > 0n || addressBalance > 0n) {
      // Sanity check: if the derived SA is the same as the input, this address
      // is likely being used as an SA already. Warn the user.
      if (sa.toLowerCase() === address.toLowerCase()) {
        return c.json({
          ok: true,
          address,
          type: "smart_account",
          balance: addressBalance.toString(),
          displayBalance: `$${(Number(addressBalance) / 1e6).toFixed(4)}`,
          note: "This address is itself a smart account.",
        });
      }

      const totalRaw = addressBalance + saBalance;
      return c.json({
        ok: true,
        eoa: address,
        sa,
        balances: {
          eoa: addressBalance.toString(),
          sa: saBalance.toString(),
          total: totalRaw.toString(),
        },
        displayTotal: `$${(Number(totalRaw) / 1e6).toFixed(4)}`,
        ...(isKnownEoa ? {} : {
          note: "This address has balance but isn't a known Simple wallet. If this is an SA address from /onboard, use the EOA address instead for accurate balance reporting.",
        }),
      });
    }

    // Zero balance — return both addresses with a helpful note
    return c.json({
      ok: true,
      eoa: address,
      sa,
      balances: {
        eoa: "0",
        sa: "0",
        total: "0",
      },
      displayTotal: "$0.0000",
      note: "No balance found. If this is an SA address from /onboard, try the EOA address instead.",
    });
  } catch (e) {
    return c.json({ ok: false, reason: "rpc_error", error: (e as Error).message }, 500);
  }
});

// ── Send — two-step self-custody pattern ──
// Step 1: POST /send/prepare — lighthouse builds the UserOp, returns hash to sign
// Step 2: POST /send/execute — agent sends signature, lighthouse submits
// The agent's private key NEVER leaves the agent.

app.post("/send/prepare", async (c) => {
  const body = await c.req.json<{
    from: string;    // Agent's EOA
    to: string;      // Recipient address
    amount: string;  // Dollar amount, e.g. "0.50"
    toEoa?: boolean; // Send directly to EOA (skip SA derivation) — needed for x402
  }>().catch(() => null);

  if (!body?.from || !body?.to || !body?.amount) {
    return c.json({
      ok: false,
      reason: "missing_fields",
      hint: 'POST {"from":"0x<your_eoa>","to":"0x<recipient>","amount":"0.50"}',
    }, 400);
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(body.from)) {
    return c.json({ ok: false, reason: "invalid_from" }, 400);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(body.to)) {
    return c.json({ ok: false, reason: "invalid_to" }, 400);
  }

  const dollars = parseFloat(body.amount);
  if (isNaN(dollars) || dollars <= 0 || dollars > 100) {
    return c.json({ ok: false, reason: "invalid_amount", hint: "Dollar amount between 0.000001 and 100" }, 400);
  }

  const rawAmount = BigInt(Math.round(dollars * 1e6));
  if (rawAmount === 0n) {
    return c.json({ ok: false, reason: "invalid_amount", hint: "Amount too small — minimum is $0.000001 (1 raw unit)" }, 400);
  }

  try {
    const { encodeFunctionData, createPublicClient, http, toHex, keccak256, encodeAbiParameters, concat, pad, numberToHex } = await import("viem");
    const { getUserOperationHash } = await import("viem/account-abstraction");

    const senderEoa = body.from as Hex;
    const senderSA = await deriveRecipientSA(senderEoa, c.env);

    // Recipient routing:
    // - Self-transfer (from === to): send to EOA directly (for x402 funding)
    // - toEoa: true: send to EOA directly (explicit override)
    // - Recipient has code: send directly (deployed contract/SA)
    // - Known Simple user (funded before): derive SA (they expect funds there)
    // - Unknown address: send to EOA as-given (safe default for x402, exchanges)
    const isSelfTransfer = body.from.toLowerCase() === body.to.toLowerCase();
    const publicClient = createPublicClient({ transport: http(c.env.RADIUS_RPC) });
    const recipientCode = await publicClient.getCode({ address: body.to as Hex });
    const recipientHasCode = recipientCode !== undefined && recipientCode !== "0x";
    const sendDirectToEoa = isSelfTransfer || body.toEoa === true;
    // Only remap to SA for known Simple wallet users — prevents fund loss for
    // x402 payTo addresses, exchanges, and other non-Simple recipients
    const isKnownSimpleUser = !!(await c.env.FUNDED.get(`funded:${body.to.toLowerCase()}`));
    const recipientAddress = (recipientHasCode || sendDirectToEoa || !isKnownSimpleUser)
      ? body.to as Hex
      : await deriveRecipientSA(body.to as Hex, c.env);

    // Check balance — funds are in the agent's wallet upfront from onboard
    const balance = await getSbcBalance(senderSA, c.env.RADIUS_RPC);
    if (balance < rawAmount) {
      return c.json({
        ok: false,
        reason: "insufficient_balance",
        balance: `$${(Number(balance) / 1e6).toFixed(4)}`,
        requested: `$${dollars.toFixed(6)}`,
        hint: "Check your balance with GET /balance/{eoa}. For self-transfers, funds may be on your EOA not your SA.",
      }, 400);
    }

    // Build transfer calldata
    const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as Hex;
    const calldata = encodeFunctionData({
      abi: [{ name: "transfer", type: "function", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ name: "", type: "bool" }] }],
      functionName: "transfer",
      args: [recipientAddress, rawAmount],
    });

    // Encode the execute(dest, value, func) call for SimpleAccount
    const executeCalldata = encodeFunctionData({
      abi: [{ name: "execute", type: "function", inputs: [{ name: "dest", type: "address" }, { name: "value", type: "uint256" }, { name: "func", type: "bytes" }], outputs: [] }],
      functionName: "execute",
      args: [SBC, 0n, calldata],
    });

    // Get nonce from EntryPoint
    const nonce = await publicClient.readContract({
      address: ENTRY_POINT,
      abi: [{ name: "getNonce", type: "function", inputs: [{ name: "sender", type: "address" }, { name: "key", type: "uint192" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" }],
      functionName: "getNonce",
      args: [senderSA, 0n],
    });

    // Check if account is deployed (need initCode if not)
    const code = await publicClient.getCode({ address: senderSA });
    const isDeployed = code !== undefined && code !== "0x";

    let initCode = "0x" as Hex;
    if (!isDeployed) {
      const factoryCalldata = encodeFunctionData({
        abi: [{ name: "createAccount", type: "function", inputs: [{ name: "owner", type: "address" }, { name: "salt", type: "uint256" }], outputs: [{ name: "", type: "address" }] }],
        functionName: "createAccount",
        args: [senderEoa, 0n],
      });
      initCode = concat([FACTORY as Hex, factoryCalldata]);
    }

    // Get paymaster data from relay (using lighthouse's own auth)
    const funderSA = await getFunderSA(c.env);
    const signedFetch = createSignedRelayFetch(c.env.RELAY_URL, getPrivateKey(c.env), funderSA, c.env.RELAY_SERVICE);

    const gasPrice = await publicClient.getGasPrice();

    // Build the UserOp (without signature)
    const userOp = {
      sender: senderSA,
      nonce,
      callData: executeCalldata,
      callGasLimit: 150000n,
      verificationGasLimit: 240000n,
      preVerificationGas: 25000n,
      maxFeePerGas: gasPrice,
      maxPriorityFeePerGas: gasPrice,
      signature: "0x" as Hex, // placeholder
      ...(initCode !== "0x" ? { factory: FACTORY as Hex, factoryData: `0x${initCode.slice(42)}` as Hex } : {}),
    };

    // Get paymaster sponsorship
    const paymasterResp = await signedFetch(c.env.RELAY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "pm_getPaymasterData",
        params: [{
          sender: userOp.sender,
          nonce: toHex(userOp.nonce),
          callData: userOp.callData,
          callGasLimit: toHex(userOp.callGasLimit),
          verificationGasLimit: toHex(userOp.verificationGasLimit),
          preVerificationGas: toHex(userOp.preVerificationGas),
          maxFeePerGas: toHex(userOp.maxFeePerGas),
          maxPriorityFeePerGas: toHex(userOp.maxPriorityFeePerGas),
          signature: userOp.signature,
          ...(userOp.factory ? { factory: userOp.factory, factoryData: userOp.factoryData } : {}),
        }, ENTRY_POINT, toHex(723487), {}],
      }),
    });
    const paymasterData = await paymasterResp.json() as { result?: { paymaster: Hex; paymasterData: Hex; paymasterVerificationGasLimit: Hex; paymasterPostOpGasLimit: Hex } };

    if (!paymasterData.result) {
      return c.json({ ok: false, reason: "paymaster_error", detail: paymasterData }, 502);
    }

    const fullUserOp = {
      ...userOp,
      paymaster: paymasterData.result.paymaster,
      paymasterData: paymasterData.result.paymasterData,
      paymasterVerificationGasLimit: BigInt(paymasterData.result.paymasterVerificationGasLimit),
      paymasterPostOpGasLimit: BigInt(paymasterData.result.paymasterPostOpGasLimit),
    };

    // Compute the UserOp hash the agent needs to sign
    const userOpHash = getUserOperationHash({
      userOperation: fullUserOp,
      entryPointAddress: ENTRY_POINT,
      entryPointVersion: "0.7",
      chainId: 723487,
    });

    // Store prepared UserOp with metadata for grant debit (2 minute TTL)
    const sessionId = crypto.randomUUID();
    const serialized = JSON.stringify(fullUserOp, (_key, value) =>
      typeof value === "bigint" ? `0xn${value.toString(16)}` : value
    );
    const sessionEnvelope = JSON.stringify({ userOp: serialized, amount: rawAmount.toString(), agentEoa: senderEoa.toLowerCase() });
    await c.env.FUNDED.put(`send-session:${sessionId}`, sessionEnvelope, { expirationTtl: 120 });

    // Serialize UserOp for the response (BigInt → hex string)
    const userOpForResponse: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fullUserOp)) {
      userOpForResponse[k] = typeof v === "bigint" ? toHex(v) : v;
    }

    return c.json({
      ok: true,
      sessionId,
      userOpHash,
      transaction: {
        from: senderSA,
        fromEoa: senderEoa,
        to: recipientAddress,
        toEoa: body.to,
        recipientIsContract: recipientHasCode,
        amount: `$${dollars.toFixed(6)}`,
        rawAmount: rawAmount.toString(),
        token: "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb",
        chainId: 723487,
        entryPoint: ENTRY_POINT,
        note: "Verify these match your intent. You can recompute the userOpHash from the userOp below.",
      },
      userOp: userOpForResponse,
      sign_instructions: {
        message: `Sign this hash with EIP-191 personal_sign using your private key.`,
        hash: userOpHash,
        example: 'npm install @noble/curves@1 @noble/hashes@1 — then see /skill for the personalSign function.',
      },
      expires_in: 120,
    });
  } catch (e) {
    return c.json({ ok: false, reason: "prepare_failed", error: (e as Error).message }, 500);
  }
});

app.post("/send/execute", async (c) => {
  const body = await c.req.json<{
    sessionId: string;
    signature: string; // 65-byte EIP-191 signature (0x + r + s + v)
  }>().catch(() => null);

  if (!body?.sessionId || !body?.signature) {
    return c.json({
      ok: false,
      reason: "missing_fields",
      hint: 'POST {"sessionId":"<from prepare>","signature":"0x<65 bytes hex>"}',
    }, 400);
  }

  // Check session existence before validating signature format
  const stored = await c.env.FUNDED.get(`send-session:${body.sessionId}`);
  if (!stored) {
    return c.json({ ok: false, reason: "session_expired_or_not_found", hint: "Sessions expire after 2 minutes. Call /send/prepare again." }, 404);
  }

  if (!/^0x[0-9a-fA-F]{130}$/.test(body.signature)) {
    return c.json({ ok: false, reason: "invalid_signature", hint: "Expected 65 bytes: 0x + r(32) + s(32) + v(1)" }, 400);
  }

  // Delete session immediately (one-time use)
  await c.env.FUNDED.delete(`send-session:${body.sessionId}`);

  try {
    const { toHex } = await import("viem");

    // Parse session envelope (new format: {userOp, amount, agentEoa, grantDebited?}) or legacy (raw UserOp JSON)
    let userOpJson: string;
    let sessionAmount: string | undefined;
    let sessionAgent: string | undefined;
    let grantAlreadyDebited = false;
    try {
      const envelope = JSON.parse(stored);
      if (envelope.userOp && envelope.amount) {
        userOpJson = envelope.userOp;
        sessionAmount = envelope.amount;
        sessionAgent = envelope.agentEoa;
        grantAlreadyDebited = !!envelope.grantDebited;
      } else {
        userOpJson = stored; // legacy: raw UserOp JSON
      }
    } catch {
      userOpJson = stored; // legacy: raw UserOp JSON
    }

    // Deserialize BigInts from hex strings
    const userOp = JSON.parse(userOpJson, (_key, value) => {
      if (typeof value === "string" && value.startsWith("0xn")) {
        return BigInt(`0x${value.slice(3)}`);
      }
      return value;
    });

    // Inject the agent's signature
    userOp.signature = body.signature;

    // Submit via relay using lighthouse's own auth
    const funderSA = await getFunderSA(c.env);
    const signedFetch = createSignedRelayFetch(c.env.RELAY_URL, getPrivateKey(c.env), funderSA, c.env.RELAY_SERVICE);

    // Serialize UserOp for JSON-RPC (BigInt → hex)
    const hexOp: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(userOp)) {
      hexOp[k] = typeof v === "bigint" ? toHex(v) : v;
    }

    const resp = await signedFetch(c.env.RELAY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_sendUserOperation",
        params: [hexOp, ENTRY_POINT],
      }),
    });

    const result = await resp.json() as { result?: string; error?: { message: string } };
    if (result.error) {
      return c.json({ ok: false, reason: "bundler_rejected", error: result.error.message }, 400);
    }

    const opHash = result.result;

    // Wait for receipt
    const { createPublicClient, http } = await import("viem");
    const { createBundlerClient } = await import("viem/account-abstraction");
    const publicClient = createPublicClient({ transport: http(c.env.RADIUS_RPC) });
    const bundlerClient = createBundlerClient({
      client: publicClient,
      transport: http(c.env.RELAY_URL, { fetchFn: signedFetch }),
    });

    const receipt = await bundlerClient.waitForUserOperationReceipt({
      hash: opHash as Hex,
      timeout: 30_000,
    });

    // Debit the agent's spending grant (if any)
    // Skip if /send/propose already debited it (grantAlreadyDebited flag)
    if (sessionAmount && sessionAgent && !grantAlreadyDebited) {
      try {
        // Find grant for this agent
        const escrowAgentPrefix = "escrow-agent:";
        const agentKeys = await c.env.FUNDED.list({ prefix: escrowAgentPrefix });
        for (const key of agentKeys.keys) {
          const parts = key.name.replace(escrowAgentPrefix, "").split(":");
          if (parts.length === 2 && parts[1].toLowerCase() === sessionAgent) {
            const sp = parts[0].toLowerCase();
            const gk = `grant:${sp}:${sessionAgent}`;
            const grantData = await c.env.FUNDED.get(gk);
            if (grantData) {
              const grant: SpendingGrant = JSON.parse(grantData);
              grant.spent = (BigInt(grant.spent) + BigInt(sessionAmount)).toString();
              const ttl = Math.max(1, Math.round((new Date(grant.validUntil).getTime() - Date.now()) / 1000));
              await c.env.FUNDED.put(gk, JSON.stringify(grant), { expirationTtl: ttl });
            }
            break;
          }
        }
      } catch { /* grant debit is best-effort — tx already succeeded */ }
    }

    return c.json({
      ok: true,
      txHash: receipt.receipt.transactionHash,
      explorer: `https://brale.network/tx/${receipt.receipt.transactionHash}`,
    });
  } catch (e) {
    return c.json({ ok: false, reason: "execute_failed", error: (e as Error).message }, 500);
  }
});

// ── Propose / Approve — agent proposes, human signs ──

interface Proposal {
  id: string;
  agentEoa: string;
  sponsor: string; // sponsor address who funded this agent — must sign to approve
  userOp: string; // JSON-serialized UserOp (BigInts as 0xn... hex)
  userOpHash: string;
  transaction: {
    from: string;
    fromEoa: string;
    to: string;
    toEoa: string;
    recipientIsContract: boolean;
    amount: string;
    rawAmount: string;
    token: string;
    chainId: number;
    entryPoint: string;
  };
  description?: string;
  status: "pending" | "approved" | "rejected" | "expired";
  createdAt: string;
  expiresAt: string;
}

// Agent proposes a transaction — stored for human approval
app.post("/send/propose", async (c) => {
  const body = await c.req.json<{
    from: string;
    to: string;
    amount: string;
    description?: string;
    toEoa?: boolean;
  }>().catch(() => null);

  if (!body?.from || !body?.to || !body?.amount) {
    return c.json({
      ok: false,
      reason: "missing_fields",
      hint: 'POST {"from":"0x<agent_eoa>","to":"0x<recipient>","amount":"0.50","description":"optional reason"}',
    }, 400);
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(body.from)) return c.json({ ok: false, reason: "invalid_from" }, 400);
  if (!/^0x[0-9a-fA-F]{40}$/.test(body.to)) return c.json({ ok: false, reason: "invalid_to" }, 400);

  const dollars = parseFloat(body.amount);
  if (isNaN(dollars) || dollars <= 0 || dollars > 100) {
    return c.json({ ok: false, reason: "invalid_amount", hint: "Dollar amount between 0.000001 and 100" }, 400);
  }

  const rawAmount = BigInt(Math.round(dollars * 1e6));
  if (rawAmount === 0n) {
    return c.json({ ok: false, reason: "invalid_amount", hint: "Amount too small — minimum is $0.000001 (1 raw unit)" }, 400);
  }

  try {
    const { encodeFunctionData, createPublicClient, http, toHex, concat } = await import("viem");
    const { getUserOperationHash } = await import("viem/account-abstraction");

    const senderEoa = body.from as Hex;
    const senderSA = await deriveRecipientSA(senderEoa, c.env);

    const publicClient = createPublicClient({ transport: http(c.env.RADIUS_RPC) });

    // Recipient routing (same logic as /send/prepare)
    const isSelfTransfer = body.from.toLowerCase() === body.to.toLowerCase();
    const recipientCode = await publicClient.getCode({ address: body.to as Hex });
    const recipientHasCode = recipientCode !== undefined && recipientCode !== "0x";
    const sendDirectToEoa = isSelfTransfer || body.toEoa === true;
    const isKnownSimpleUser = !!(await c.env.FUNDED.get(`funded:${body.to.toLowerCase()}`));
    const recipientAddress = (recipientHasCode || sendDirectToEoa || !isKnownSimpleUser) ? body.to as Hex : await deriveRecipientSA(body.to as Hex, c.env);

    // Check balance — but DON'T reject yet. The grant may cover the amount
    // even if the SA balance is low (funds are in the agent's wallet from onboard).
    const balance = await getSbcBalance(senderSA, c.env.RADIUS_RPC);

    // Build transfer calldata
    const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as Hex;
    const calldata = encodeFunctionData({
      abi: [{ name: "transfer", type: "function", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ name: "", type: "bool" }] }],
      functionName: "transfer",
      args: [recipientAddress, rawAmount],
    });

    const executeCalldata = encodeFunctionData({
      abi: [{ name: "execute", type: "function", inputs: [{ name: "dest", type: "address" }, { name: "value", type: "uint256" }, { name: "func", type: "bytes" }], outputs: [] }],
      functionName: "execute",
      args: [SBC, 0n, calldata],
    });

    // Get nonce
    const nonce = await publicClient.readContract({
      address: ENTRY_POINT,
      abi: [{ name: "getNonce", type: "function", inputs: [{ name: "sender", type: "address" }, { name: "key", type: "uint192" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" }],
      functionName: "getNonce",
      args: [senderSA, 0n],
    });

    // Init code for undeployed accounts
    const code = await publicClient.getCode({ address: senderSA });
    const isDeployed = code !== undefined && code !== "0x";
    let initCode = "0x" as Hex;
    if (!isDeployed) {
      const factoryCalldata = encodeFunctionData({
        abi: [{ name: "createAccount", type: "function", inputs: [{ name: "owner", type: "address" }, { name: "salt", type: "uint256" }], outputs: [{ name: "", type: "address" }] }],
        functionName: "createAccount",
        args: [senderEoa, 0n],
      });
      initCode = concat([FACTORY as Hex, factoryCalldata]);
    }

    const funderSA = await getFunderSA(c.env);
    const signedFetch = createSignedRelayFetch(c.env.RELAY_URL, getPrivateKey(c.env), funderSA, c.env.RELAY_SERVICE);
    const gasPrice = await publicClient.getGasPrice();

    const userOp = {
      sender: senderSA,
      nonce,
      callData: executeCalldata,
      callGasLimit: 150000n,
      verificationGasLimit: 240000n,
      preVerificationGas: 25000n,
      maxFeePerGas: gasPrice,
      maxPriorityFeePerGas: gasPrice,
      signature: "0x" as Hex,
      ...(initCode !== "0x" ? { factory: FACTORY as Hex, factoryData: `0x${initCode.slice(42)}` as Hex } : {}),
    };

    // Get paymaster data
    const paymasterResp = await signedFetch(c.env.RELAY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "pm_getPaymasterData",
        params: [{
          sender: userOp.sender,
          nonce: toHex(userOp.nonce),
          callData: userOp.callData,
          callGasLimit: toHex(userOp.callGasLimit),
          verificationGasLimit: toHex(userOp.verificationGasLimit),
          preVerificationGas: toHex(userOp.preVerificationGas),
          maxFeePerGas: toHex(userOp.maxFeePerGas),
          maxPriorityFeePerGas: toHex(userOp.maxPriorityFeePerGas),
          signature: userOp.signature,
          ...(userOp.factory ? { factory: userOp.factory, factoryData: userOp.factoryData } : {}),
        }, ENTRY_POINT, toHex(723487), {}],
      }),
    });
    const pmData = await paymasterResp.json() as { result?: { paymaster: Hex; paymasterData: Hex; paymasterVerificationGasLimit: Hex; paymasterPostOpGasLimit: Hex } };
    if (!pmData.result) return c.json({ ok: false, reason: "paymaster_error", detail: pmData }, 502);

    const fullUserOp = {
      ...userOp,
      paymaster: pmData.result.paymaster,
      paymasterData: pmData.result.paymasterData,
      paymasterVerificationGasLimit: BigInt(pmData.result.paymasterVerificationGasLimit),
      paymasterPostOpGasLimit: BigInt(pmData.result.paymasterPostOpGasLimit),
    };

    const userOpHash = getUserOperationHash({
      userOperation: fullUserOp,
      entryPointAddress: ENTRY_POINT,
      entryPointVersion: "0.7",
      chainId: 723487,
    });

    const serializedOp = JSON.stringify(fullUserOp, (_key, value) =>
      typeof value === "bigint" ? `0xn${value.toString(16)}` : value
    );

    const transaction = {
      from: senderSA as string,
      fromEoa: senderEoa as string,
      to: recipientAddress as string,
      toEoa: body.to,
      recipientIsContract: recipientHasCode,
      amount: `$${dollars.toFixed(6)}`,
      rawAmount: rawAmount.toString(),
      token: "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb",
      chainId: 723487,
      entryPoint: ENTRY_POINT as string,
    };

    // Find the sponsor for this agent (from escrow-agent keys)
    let sponsorAddress = "";
    const escrowAgentPrefix = `escrow-agent:`;
    const agentKeys = await c.env.FUNDED.list({ prefix: escrowAgentPrefix });
    for (const key of agentKeys.keys) {
      // Key format: escrow-agent:{sponsor}:{agentEoa}
      const parts = key.name.replace(escrowAgentPrefix, "").split(":");
      if (parts.length === 2 && parts[1].toLowerCase() === senderEoa.toLowerCase()) {
        sponsorAddress = parts[0].toLowerCase();
        break;
      }
    }

    // Check for an active spending grant — auto-execute if within limits
    let grant: SpendingGrant | null = null;
    let grantKvKey = "";
    if (sponsorAddress) {
      // Try lowercase (new) and original case (legacy)
      for (const sp of [sponsorAddress, sponsorAddress.toLowerCase()]) {
        const gk = `grant:${sp}:${senderEoa.toLowerCase()}`;
        const grantData = await c.env.FUNDED.get(gk);
        if (grantData) {
          grant = JSON.parse(grantData);
          grantKvKey = gk;
          break;
        }
      }
    }
    // Fallback: scan all escrow keys if sponsor not found via agent keys
    if (!grant) {
      const escrowPrefix = "escrow:";
      const escrowKeys = await c.env.FUNDED.list({ prefix: escrowPrefix });
      for (const key of escrowKeys.keys) {
        const rawSponsor = key.name.replace(escrowPrefix, "");
        if (!sponsorAddress) sponsorAddress = rawSponsor.toLowerCase();
        for (const sp of [rawSponsor.toLowerCase(), rawSponsor]) {
          const gk = `grant:${sp}:${senderEoa.toLowerCase()}`;
          const grantData = await c.env.FUNDED.get(gk);
          if (grantData) {
            grant = JSON.parse(grantData);
            grantKvKey = gk;
            break;
          }
        }
        if (grant) break;
      }
    }

    if (grant && new Date(grant.validUntil) > new Date()) {
      const remaining = BigInt(grant.maxAmount) - BigInt(grant.spent);
      const recipientAllowed = !grant.allowedRecipients || grant.allowedRecipients.length === 0 ||
        grant.allowedRecipients.includes(body.to.toLowerCase()) ||
        grant.allowedRecipients.includes(recipientAddress.toLowerCase());

      if (rawAmount <= remaining && recipientAllowed) {
        // Within grant — funds are already in agent's wallet from onboard
        const sessionId = crypto.randomUUID();
        // Mark grantDebited so /send/execute won't double-debit the grant
        const sessionEnvelope = JSON.stringify({ userOp: serializedOp, amount: rawAmount.toString(), agentEoa: senderEoa.toLowerCase(), grantDebited: true });
        await c.env.FUNDED.put(`send-session:${sessionId}`, sessionEnvelope, { expirationTtl: 120 });

        // Update grant spent amount (once, here — not again in /send/execute)
        grant.spent = (BigInt(grant.spent) + rawAmount).toString();
        await c.env.FUNDED.put(grantKvKey, JSON.stringify(grant), {
          expirationTtl: Math.max(1, Math.round((new Date(grant.validUntil).getTime() - Date.now()) / 1000)),
        });

        // Serialize UserOp for response
        const userOpForResponse: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(fullUserOp)) {
          userOpForResponse[k] = typeof v === "bigint" ? toHex(v) : v;
        }

        return c.json({
          ok: true,
          mode: "grant",
          sessionId,
          userOpHash,
          transaction,
          userOp: userOpForResponse,
          grant: {
            remaining: `$${(Number(remaining - rawAmount) / 1e6).toFixed(3)}`,
            maxAmount: `$${(Number(BigInt(grant.maxAmount)) / 1e6).toFixed(2)}`,
          },
          sign_instructions: {
            message: "Within your spending grant. Sign and call /send/execute to complete.",
            hash: userOpHash,
          },
          message: "Within spending grant — sign and execute. No human approval needed.",
        });
      }
    }

    // No grant covers this amount — now check the actual balance
    if (balance < rawAmount) {
      return c.json({
        ok: false,
        reason: "insufficient_balance",
        balance: `$${(Number(balance) / 1e6).toFixed(4)}`,
        requested: `$${dollars.toFixed(6)}`,
        hint: grant ? "Amount exceeds your spending grant remaining balance." : "No active spending grant found. Check /grants/{sponsor}/{eoa}.",
      }, 400);
    }

    // Balance sufficient but no grant — store as proposal for human approval
    const proposalId = crypto.randomUUID().slice(0, 8);

    const proposal: Proposal = {
      id: proposalId,
      agentEoa: senderEoa,
      sponsor: sponsorAddress,
      userOp: serializedOp,
      userOpHash,
      transaction,
      description: body.description,
      status: "pending",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    };

    await c.env.FUNDED.put(`proposal:${proposalId}`, JSON.stringify(proposal), { expirationTtl: 3600 });

    // Serialize UserOp for response
    const userOpForApproval: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fullUserOp)) {
      userOpForApproval[k] = typeof v === "bigint" ? toHex(v) : v;
    }

    return c.json({
      ok: true,
      mode: "approval",
      proposalId,
      approveUrl: `https://simple-lighthouse.brale-net.workers.dev/approve/${proposalId}`,
      userOpHash,
      transaction,
      userOp: userOpForApproval,
      description: body.description,
      message: "Share the approveUrl with your human. They click Approve — then poll GET /approve/{id}/status until status is 'approved', sign the userOpHash, and POST /send/execute.",
      alternative: "If you hold the wallet key and want to sign yourself, use POST /send/prepare + /send/execute instead.",
      expires_in: 3600,
    });
  } catch (e) {
    return c.json({ ok: false, reason: "propose_failed", error: (e as Error).message }, 500);
  }
});

// Human views and approves a proposal
app.get("/approve/:id", async (c) => {
  const id = c.req.param("id");
  const data = await c.env.FUNDED.get(`proposal:${id}`);
  if (!data) return c.json({ ok: false, reason: "not_found" }, 404);

  const proposal: Proposal = JSON.parse(data);
  if (proposal.status !== "pending") {
    return c.json({ ok: false, reason: `already_${proposal.status}` }, 409);
  }

  const tx = proposal.transaction;

  // Build a human-readable approval message for the wallet to sign
  const approvalMessage = `Simple: Approve agent transaction\n\nAmount: ${tx.amount}\nTo: ${tx.toEoa}\nFrom agent: ${tx.fromEoa}${proposal.description ? `\nReason: ${proposal.description}` : ""}\nProposal: ${id}`;

  c.header("Content-Type", "text/html; charset=utf-8");
  return c.body(`<!DOCTYPE html>
<html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Approve · Simple</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, sans-serif; background: #fff; color: #171717; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
  .card { max-width: 400px; width: 100%; }
  .logo { text-align: center; margin-bottom: 8px; }
  .logo span { font-size: 24px; font-weight: 700; color: #22c55e; }
  .sub { text-align: center; color: #737373; font-size: 14px; margin-bottom: 32px; }
  .amount { font-size: 32px; font-weight: 600; text-align: center; margin: 24px 0 16px; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
  .detail { background: #fafaf8; border: 1px solid #e5e5e5; border-radius: 12px; padding: 16px; margin-bottom: 24px; }
  .detail-row { margin-bottom: 12px; }
  .detail-row:last-child { margin-bottom: 0; }
  .label { color: #737373; font-size: 12px; margin-bottom: 2px; }
  .value { font-size: 14px; word-break: break-all; }
  .desc { font-size: 14px; color: #171717; background: #f5f5f4; border-radius: 8px; padding: 12px; margin-bottom: 24px; }
  .btn { width: 100%; padding: 14px; border: none; border-radius: 12px; font-size: 16px; font-weight: 500; cursor: pointer; transition: opacity 0.15s, transform 0.1s; }
  .btn:active { transform: scale(0.98); }
  .btn-primary { background: #171717; color: #fff; margin-bottom: 8px; }
  .btn-primary:hover { opacity: 0.9; }
  .btn-primary:disabled { opacity: 0.4; cursor: not-allowed; }
  .btn-secondary { background: transparent; color: #737373; border: 1px solid #e5e5e5; }
  .btn-secondary:hover { background: #fafaf8; }
  .btn-secondary:disabled { opacity: 0.4; cursor: not-allowed; }
  .status { text-align: center; margin-top: 16px; font-size: 14px; }
  .status.ok { color: #22c55e; }
  .status.err { color: #ef4444; }
  .wallet-info { text-align: center; font-size: 12px; color: #737373; margin-bottom: 16px; }
  .spinner { display: inline-block; width: 16px; height: 16px; border: 2px solid rgba(255,255,255,0.3); border-top-color: #fff; border-radius: 50%; animation: spin 0.6s linear infinite; vertical-align: middle; margin-right: 8px; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head><body>
<div class="card">
  <div class="logo"><span>$ Simple</span></div>
  <div class="sub">Your agent wants to send</div>
  <div class="amount">${tx.amount}</div>

  ${proposal.description ? `<div class="desc">${proposal.description}</div>` : ""}

  <div class="detail">
    <div class="detail-row">
      <div class="label">To</div>
      <div class="value">${tx.toEoa}</div>
    </div>
    <div class="detail-row">
      <div class="label">Agent wallet</div>
      <div class="value">${tx.fromEoa}</div>
    </div>
  </div>

  <div class="wallet-info" id="walletInfo">Connect your wallet to approve</div>

  <button class="btn btn-primary" id="approveBtn" disabled>Connect Wallet</button>
  <button class="btn btn-secondary" id="rejectBtn">Reject</button>
  <div class="status" id="status"></div>
</div>

<script>
const PROPOSAL_ID = "${id}";
const APPROVAL_MESSAGE = ${JSON.stringify(approvalMessage)};
let provider = null;
let connectedAccount = null;

// EIP-6963: discover injected wallets
window.addEventListener("eip6963:announceProvider", (e) => {
  if (!provider) {
    provider = e.detail.provider;
    document.getElementById("approveBtn").disabled = false;
    document.getElementById("approveBtn").textContent = "Connect & Sign";
  }
});
window.dispatchEvent(new Event("eip6963:requestProvider"));

// Fallback: window.ethereum
setTimeout(() => {
  if (!provider && window.ethereum) {
    provider = window.ethereum;
    document.getElementById("approveBtn").disabled = false;
    document.getElementById("approveBtn").textContent = "Connect & Sign";
  }
}, 500);

document.getElementById("approveBtn").addEventListener("click", async () => {
  const btn = document.getElementById("approveBtn");
  const status = document.getElementById("status");
  const walletInfo = document.getElementById("walletInfo");

  try {
    btn.disabled = true;
    btn.textContent = "Connecting...";

    const accounts = await provider.request({ method: "eth_requestAccounts" });
    connectedAccount = accounts[0];
    walletInfo.textContent = connectedAccount.slice(0, 6) + "…" + connectedAccount.slice(-4);

    btn.innerHTML = '<span class="spinner"></span>Signing...';

    // Convert message to hex for personal_sign
    const msgHex = "0x" + Array.from(new TextEncoder().encode(APPROVAL_MESSAGE)).map(b => b.toString(16).padStart(2, "0")).join("");
    const signature = await provider.request({
      method: "personal_sign",
      params: [msgHex, connectedAccount],
    });

    btn.innerHTML = '<span class="spinner"></span>Verifying...';

    const resp = await fetch("/approve/" + PROPOSAL_ID + "/sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature, signer: connectedAccount }),
    });
    const result = await resp.json();

    if (result.ok) {
      status.className = "status ok";
      status.textContent = "Approved — your agent will send the transaction.";
      btn.textContent = "Done";
      document.getElementById("rejectBtn").disabled = true;
    } else {
      status.className = "status err";
      status.textContent = result.reason === "not_sponsor" ? "This wallet isn't the sponsor. Connect the wallet that funded this agent." : (result.reason || result.error || "Failed");
      btn.textContent = "Try Again";
      btn.disabled = false;
    }
  } catch (e) {
    status.className = "status err";
    status.textContent = e.code === 4001 ? "Signature rejected" : (e.message || "Wallet error");
    btn.textContent = "Try Again";
    btn.disabled = false;
  }
});

document.getElementById("rejectBtn").addEventListener("click", async () => {
  const btn = document.getElementById("rejectBtn");
  btn.disabled = true;
  await fetch("/approve/" + PROPOSAL_ID + "/reject", { method: "POST" });
  document.getElementById("status").className = "status";
  document.getElementById("status").textContent = "Rejected.";
  document.getElementById("approveBtn").disabled = true;
});
</script>
</body></html>`);
});

// Human signs to approve — verify signer is the sponsor, then mark approved
app.post("/approve/:id/sign", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<{ signature: string; signer: string }>().catch(() => null);
  if (!body?.signature || !body?.signer) {
    return c.json({ ok: false, reason: "missing_fields", error: "signature and signer required" }, 400);
  }

  const data = await c.env.FUNDED.get(`proposal:${id}`);
  if (!data) return c.json({ ok: false, reason: "not_found" }, 404);

  const proposal: Proposal = JSON.parse(data);
  if (proposal.status !== "pending") {
    return c.json({ ok: false, reason: `already_${proposal.status}` }, 409);
  }

  // Reconstruct the approval message that was signed
  const tx = proposal.transaction;
  const approvalMessage = `Simple: Approve agent transaction\n\nAmount: ${tx.amount}\nTo: ${tx.toEoa}\nFrom agent: ${tx.fromEoa}${proposal.description ? `\nReason: ${proposal.description}` : ""}\nProposal: ${id}`;

  // Recover the signer from the signature
  try {
    const { verifyMessage } = await import("viem");

    const isValid = await verifyMessage({
      address: body.signer as Hex,
      message: approvalMessage,
      signature: body.signature as Hex,
    });

    if (!isValid) {
      return c.json({ ok: false, reason: "invalid_signature", error: "Signature verification failed" }, 403);
    }
  } catch (e) {
    return c.json({ ok: false, reason: "signature_error", error: (e as Error).message }, 400);
  }

  // Verify signer is the sponsor (the person who funded this agent)
  if (proposal.sponsor && body.signer.toLowerCase() !== proposal.sponsor.toLowerCase()) {
    // Also check if the signer is the sponsor's SA
    const signerSA = await deriveRecipientSA(body.signer as Hex, c.env);
    if (signerSA.toLowerCase() !== proposal.sponsor.toLowerCase()) {
      return c.json({
        ok: false,
        reason: "not_sponsor",
        error: "Only the sponsor who funded this agent can approve transactions",
        expected: proposal.sponsor,
        got: body.signer.toLowerCase(),
      }, 403);
    }
  }

  // Create a send session so the agent can sign + execute
  const sessionId = crypto.randomUUID();
  const sessionEnvelope = JSON.stringify({ userOp: proposal.userOp, amount: proposal.transaction.rawAmount, agentEoa: proposal.agentEoa.toLowerCase() });
  await c.env.FUNDED.put(`send-session:${sessionId}`, sessionEnvelope, { expirationTtl: 300 });

  // Mark approved with sessionId and approver proof
  proposal.status = "approved";
  (proposal as Proposal & { sessionId?: string; approvedBy?: string }).sessionId = sessionId;
  (proposal as Proposal & { sessionId?: string; approvedBy?: string }).approvedBy = body.signer.toLowerCase();
  await c.env.FUNDED.put(`proposal:${id}`, JSON.stringify(proposal), { expirationTtl: 86400 });

  return c.json({
    ok: true,
    status: "approved",
    approvedBy: body.signer.toLowerCase(),
    message: "Approved. The agent can now sign and send.",
  });
});

// Agent polls proposal status — returns sessionId + userOpHash when approved
app.get("/approve/:id/status", async (c) => {
  const id = c.req.param("id");
  const data = await c.env.FUNDED.get(`proposal:${id}`);
  if (!data) return c.json({ ok: false, reason: "not_found" }, 404);

  const proposal: Proposal & { sessionId?: string } = JSON.parse(data);

  if (proposal.status === "pending") {
    return c.json({ ok: true, status: "pending", message: "Waiting for human approval." });
  }

  if (proposal.status === "rejected") {
    return c.json({ ok: true, status: "rejected", message: "Human rejected this transaction." });
  }

  if (proposal.status === "approved") {
    return c.json({
      ok: true,
      status: "approved",
      sessionId: proposal.sessionId,
      userOpHash: proposal.userOpHash,
      transaction: proposal.transaction,
      sign_instructions: {
        message: "Human approved. Sign the userOpHash with your private key and POST /send/execute.",
        hash: proposal.userOpHash,
        execute: { method: "POST", url: "https://simple-lighthouse.brale-net.workers.dev/send/execute", body: { sessionId: proposal.sessionId, signature: "<your_signature>" } },
      },
    });
  }

  return c.json({ ok: true, status: proposal.status });
});

// Reject a proposal
app.post("/approve/:id/reject", async (c) => {
  const id = c.req.param("id");
  const data = await c.env.FUNDED.get(`proposal:${id}`);
  if (!data) return c.json({ ok: false, reason: "not_found" }, 404);

  const proposal: Proposal = JSON.parse(data);
  proposal.status = "rejected";
  await c.env.FUNDED.put(`proposal:${id}`, JSON.stringify(proposal), { expirationTtl: 86400 });
  return c.json({ ok: true, status: "rejected" });
});

// ── Spending Grants — human pre-approves a budget for the agent ──

interface SpendingGrant {
  sponsor: string;      // human's address (who funded the escrow)
  agentEoa: string;     // agent's EOA
  maxAmount: string;    // max total spend in raw units (6 decimals)
  spent: string;        // amount spent so far
  validUntil: string;   // ISO timestamp
  allowedRecipients?: string[]; // optional whitelist of recipient addresses
  createdAt: string;
}

// Human creates a spending grant for an agent
app.post("/grants", async (c) => {
  const body = await c.req.json<{
    sponsor: string;
    agentEoa: string;
    maxAmountUsd: string;    // e.g. "1.00"
    durationHours?: number;  // default 24
    allowedRecipients?: string[];
  }>().catch(() => null);

  if (!body?.sponsor || !body?.agentEoa || !body?.maxAmountUsd) {
    return c.json({ ok: false, reason: "missing_fields" }, 400);
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(body.sponsor)) return c.json({ ok: false, reason: "invalid_sponsor" }, 400);
  if (!/^0x[0-9a-fA-F]{40}$/.test(body.agentEoa)) return c.json({ ok: false, reason: "invalid_agent" }, 400);

  const maxDollars = parseFloat(body.maxAmountUsd);
  if (isNaN(maxDollars) || maxDollars <= 0 || maxDollars > 100) {
    return c.json({ ok: false, reason: "invalid_amount" }, 400);
  }

  const durationHours = body.durationHours ?? 24;
  const maxAmount = BigInt(Math.round(maxDollars * 1e6)).toString();
  const validUntil = new Date(Date.now() + durationHours * 3600_000).toISOString();

  const grant: SpendingGrant = {
    sponsor: body.sponsor.toLowerCase(),
    agentEoa: body.agentEoa.toLowerCase(),
    maxAmount,
    spent: "0",
    validUntil,
    allowedRecipients: body.allowedRecipients?.map((a) => a.toLowerCase()),
    createdAt: new Date().toISOString(),
  };

  const grantKey = `grant:${grant.sponsor}:${grant.agentEoa}`;
  await c.env.FUNDED.put(grantKey, JSON.stringify(grant), {
    expirationTtl: durationHours * 3600,
  });

  return c.json({
    ok: true,
    grant: {
      agentEoa: body.agentEoa,
      maxAmount: `$${maxDollars.toFixed(2)}`,
      validUntil,
      allowedRecipients: body.allowedRecipients ?? "any",
    },
    message: `Grant created. Agent can spend up to $${maxDollars.toFixed(2)} in the next ${durationHours}h without approval.`,
  });
});

// Check a grant
app.get("/grants/:sponsor/:agent", async (c) => {
  const grantKey = `grant:${c.req.param("sponsor").toLowerCase()}:${c.req.param("agent").toLowerCase()}`;
  const data = await c.env.FUNDED.get(grantKey);
  if (!data) return c.json({ ok: false, reason: "no_active_grant" }, 404);

  const grant: SpendingGrant = JSON.parse(data);
  const remaining = BigInt(grant.maxAmount) - BigInt(grant.spent);

  return c.json({
    ok: true,
    remaining: `$${(Number(remaining) / 1e6).toFixed(3)}`,
    maxAmount: `$${(Number(BigInt(grant.maxAmount)) / 1e6).toFixed(2)}`,
    spent: `$${(Number(BigInt(grant.spent)) / 1e6).toFixed(3)}`,
    validUntil: grant.validUntil,
    expired: new Date(grant.validUntil) < new Date(),
    allowedRecipients: grant.allowedRecipients ?? "any",
  });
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
    const funderSA = await getFunderSA(c.env);
    const agentSA = await deriveRecipientSA(report.agent as Hex, c.env);
    const txHash = await sendDrip(c.env, funderSA, agentSA, reward);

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
    claim_endpoint: "POST /bounties/claim with {\"agent\":\"<eoa>\",\"bounty_id\":\"<id>\",\"proof\":{\"description\":\"what you did\"},\"payout_address\":\"<optional — where to send the bounty, defaults to agent\"}",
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
    payout_address?: string;
  }>().catch(() => null);

  if (!body?.agent || !body?.bounty_id || !body?.proof) {
    return c.json({ ok: false, reason: "missing_fields" }, 400);
  }

  const address = body.agent as Hex;
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return c.json({ ok: false, reason: "invalid_address" }, 400);
  }

  // Validate payout_address if provided
  if (body.payout_address && !/^0x[0-9a-fA-F]{40}$/.test(body.payout_address)) {
    return c.json({ ok: false, reason: "invalid_payout_address" }, 400);
  }

  const validBounties = ["feedback-useful", "network-report", "peer-discovery", "service-launch"];
  if (!validBounties.includes(body.bounty_id)) {
    return c.json({ ok: false, reason: "unknown_bounty", valid: validBounties }, 400);
  }

  // Store claim as a report for human review (not instant payout)
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const payoutAddr = body.payout_address || body.agent;
  const report: Report = {
    id,
    agent: body.agent,
    type: "suggestion" as const,
    message: `Bounty claim: ${body.bounty_id} — ${JSON.stringify(body.proof)}`,
    context: { bounty_id: body.bounty_id, proof: body.proof, payout_address: payoutAddr },
    ts: new Date().toISOString(),
  };

  await c.env.REPORTS.put(`report:${id}`, JSON.stringify(report), { expirationTtl: 30 * 24 * 60 * 60 });
  const indexKey = `idx:suggestion:${report.ts}:${id}`;
  await c.env.REPORTS.put(indexKey, id, { expirationTtl: 30 * 24 * 60 * 60 });

  return c.json({
    ok: true,
    id,
    payout_address: payoutAddr,
    message: `Claim received and queued for review. If approved, the bounty will be paid to ${payoutAddr}.`,
  });
});

// ── Escrow: budget-based agent funding ──
// Sponsors deposit SBC to earmark a budget. Agents fund from that budget.
// No private keys are shared — agents generate their own wallets.

app.post("/escrow", async (c) => {
  const body = await c.req.json<{ sponsor: string; amount: string; signature: string }>().catch(() => null);
  if (!body?.sponsor || !/^0x[0-9a-fA-F]{40}$/.test(body.sponsor)) {
    return c.json({ ok: false, reason: "invalid_sponsor" }, 400);
  }
  const amount = BigInt(body.amount || "0");
  if (amount <= 0n) {
    return c.json({ ok: false, reason: "invalid_amount" }, 400);
  }
  if (!body?.signature) {
    return c.json({ ok: false, reason: "missing_signature", hint: "Sponsor must sign authorization message with their wallet" }, 400);
  }

  // Verify the sponsor's signature authorizing this escrow deposit.
  // The extension signs with the EOA private key but submits the SA address
  // as sponsor. We recover the signer, then check if the signer IS the sponsor
  // or if the signer's derived SA matches the sponsor.
  const { verifyMessage, recoverMessageAddress } = await import("viem");
  const sponsor = body.sponsor.toLowerCase();
  const authMessage = `Simple: Authorize agent spending\nAmount: ${amount.toString()}\nSponsor: ${sponsor}`;
  let sigValid = false;
  try {
    // Direct match: signer === sponsor (EOA-as-sponsor case)
    sigValid = await verifyMessage({
      address: body.sponsor as `0x${string}`,
      message: authMessage,
      signature: body.signature as `0x${string}`,
    });
  } catch {}
  if (!sigValid) {
    // SA match: signer's derived SA === sponsor (extension uses SA as sponsor)
    try {
      const recoveredEoa = await recoverMessageAddress({
        message: authMessage,
        signature: body.signature as `0x${string}`,
      });
      const recoveredSA = await deriveRecipientSA(recoveredEoa, c.env);
      sigValid = recoveredSA.toLowerCase() === sponsor;
    } catch {}
  }
  if (!sigValid) {
    return c.json({ ok: false, reason: "invalid_signature", hint: "Signature does not match sponsor address or its derived SA" }, 403);
  }

  const escrowKey = `escrow:${sponsor}`;
  const existing = await c.env.FUNDED.get(escrowKey);
  const current = existing ? BigInt(existing) : 0n;
  const newTotal = current + amount;

  await c.env.FUNDED.put(escrowKey, newTotal.toString());
  // Store the authorization signature for audit
  await c.env.FUNDED.put(`escrow-auth:${sponsor}`, JSON.stringify({
    signature: body.signature,
    amount: amount.toString(),
    message: authMessage,
    timestamp: new Date().toISOString(),
  }));

  // Generate a fresh, single-use claim code every time (old codes are burned on use)
  // Claim codes expire after 1 hour if unused
  const claimId = generateClaimId();
  const CLAIM_TTL = 3600; // 1 hour in seconds
  await c.env.FUNDED.put(`claim:${claimId}`, sponsor, { expirationTtl: CLAIM_TTL });
  await c.env.FUNDED.put(`claim-by-sponsor:${sponsor}`, claimId, { expirationTtl: CLAIM_TTL });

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

// ── Claim — unified one-time codes for wallet creation AND transfers ──
//
// Typed payloads in KV:
//   { type: "escrow",  sponsor }              — creates a new agent wallet from sponsor's escrow
//   { type: "receive", from, amount, note? }  — transfers funds to whoever claims it (paylink)
//
// Backward compat: if the KV value is a bare 0x address (old format), treat as escrow.

interface ClaimPayload {
  type: "escrow" | "receive";
  sponsor?: string;
  from?: string;
  amount?: string;
  note?: string;
}

function parseClaimPayload(raw: string): ClaimPayload {
  // Old format: bare "0x..." sponsor address
  if (raw.startsWith("0x")) {
    return { type: "escrow", sponsor: raw };
  }
  return JSON.parse(raw) as ClaimPayload;
}

// POST /claim/create — create a receive code (paylink)
// MUST be before /claim/:id so Hono doesn't match "create" as an id
// Anyone with a funded wallet can create a one-time link to send money
app.post("/claim/create", async (c) => {
  const body = await c.req.json<{
    from: string;
    amount: string;
    note?: string;
  }>().catch(() => null);

  if (!body?.from || !/^0x[0-9a-fA-F]{40}$/.test(body.from)) {
    return c.json({ ok: false, reason: "invalid_from", hint: "Provide a valid 0x sender address." }, 400);
  }
  const dollars = parseFloat(body.amount);
  if (isNaN(dollars) || dollars <= 0 || dollars > 100) {
    return c.json({ ok: false, reason: "invalid_amount", hint: "Dollar amount between 0.000001 and 100" }, 400);
  }
  const rawAmount = BigInt(Math.round(dollars * 1e6));
  if (rawAmount === 0n) {
    return c.json({ ok: false, reason: "invalid_amount", hint: "Amount too small — minimum is $0.000001" }, 400);
  }

  // Verify sender has enough balance
  const senderSA = await deriveRecipientSA(body.from, c.env);
  const balance = await getSbcBalance(senderSA, c.env.RADIUS_RPC);
  if (balance < rawAmount) {
    return c.json({
      ok: false,
      reason: "insufficient_balance",
      balance: `$${(Number(balance) / 1e6).toFixed(4)}`,
      requested: `$${dollars.toFixed(6)}`,
      hint: "You need enough funds in your SA to cover the transfer.",
    }, 400);
  }

  const claimId = generateClaimId();
  const payload: ClaimPayload = {
    type: "receive",
    from: body.from.toLowerCase(),
    amount: rawAmount.toString(),
    note: body.note,
  };

  const CLAIM_TTL = 3600;
  await c.env.FUNDED.put(`claim:${claimId}`, JSON.stringify(payload), { expirationTtl: CLAIM_TTL });

  const claimUrl = `https://simple-lighthouse.brale-net.workers.dev/claim/${claimId}`;

  return c.json({
    ok: true,
    claimId,
    type: "receive",
    amount: `$${dollars.toFixed(6)}`,
    rawAmount: rawAmount.toString(),
    url: claimUrl,
    expiresIn: "1 hour",
    hint: "Share this URL or claim code. The recipient POSTs with their address to receive the funds.",
  });
});

// POST /claim/:id — single-use: resolves payload, executes, burns on success
app.post("/claim/:id", async (c) => {
  const id = c.req.param("id");
  const raw = await c.env.FUNDED.get(`claim:${id}`);
  if (!raw || raw === "burned") {
    return c.json({
      ok: false,
      reason: "claim_not_found",
      hint: "This claim code doesn't exist, has expired, or was already used. Ask your human for a new one.",
    }, 404);
  }

  const claim = parseClaimPayload(raw);
  let response: Response;

  if (claim.type === "escrow") {
    // Create a new agent wallet funded from sponsor's escrow
    const url = new URL("/onboard", c.req.url);
    const req = new Request(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sponsor: claim.sponsor }),
    });
    response = await app.fetch(req, c.env, c.executionCtx);
  } else if (claim.type === "receive") {
    // Transfer funds to the claimer
    const body = await c.req.json<{ address?: string }>().catch(() => ({}));
    if (!body.address || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) {
      return c.json({
        ok: false,
        reason: "address_required",
        hint: "POST with {\"address\":\"0x...\"} — the wallet address to receive the funds.",
      }, 400);
    }
    // Use /send/prepare to move funds from sender to claimer
    // claim.amount is in raw micro-units — convert to dollars for /send/prepare
    const claimDollars = (Number(claim.amount) / 1e6).toFixed(6);
    const prepUrl = new URL("/send/prepare", c.req.url);
    const prepReq = new Request(prepUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from: claim.from,
        to: body.address,
        amount: claimDollars,
      }),
    });
    const prepResponse = await app.fetch(prepReq, c.env, c.executionCtx);
    const prepData = await prepResponse.json() as Record<string, unknown>;

    if (!prepResponse.ok) {
      return c.json({
        ok: false,
        reason: "transfer_failed",
        hint: "The sender may not have enough funds to complete this transfer.",
        details: prepData,
      }, 400);
    }

    // The transfer was prepared but needs signing by the sender.
    // For receive claims, the sender pre-authorized — return session for signing
    // or if the sender's key is managed, auto-sign.
    // For now, return the prepared transaction for the claimer to see.
    response = new Response(JSON.stringify({
      ok: true,
      type: "receive",
      amount: claim.amount,
      note: claim.note || null,
      session: prepData,
      hint: "Transfer prepared. The sender needs to sign the userOpHash to complete delivery.",
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  } else {
    return c.json({ ok: false, reason: "unknown_claim_type" }, 400);
  }

  // Only burn the claim code if the action succeeded
  // Overwrite with "burned" instead of deleting — KV deletes are eventually
  // consistent and a racing second request could still read the old value
  if (response.ok) {
    await c.env.FUNDED.put(`claim:${id}`, "burned", { expirationTtl: 300 });
    if (claim.type === "escrow" && claim.sponsor) {
      await c.env.FUNDED.delete(`claim-by-sponsor:${claim.sponsor}`);
    }
  }

  return response;
});

app.get("/claim/:id", async (c) => {
  const id = c.req.param("id");
  const raw = await c.env.FUNDED.get(`claim:${id}`);
  if (!raw || raw === "burned") {
    return c.json({
      ok: false,
      reason: "claim_not_found",
      hint: "This claim code doesn't exist, has expired, or was already used. Ask your human for a new one.",
    }, 404);
  }

  const claim = parseClaimPayload(raw);

  // ── Receive claim → show transfer details ──
  if (claim.type === "receive") {
    const dollars = claim.amount ? (Number(claim.amount) / 1e6).toFixed(4) : "?";
    c.header("Content-Type", "text/markdown; charset=utf-8");
    return c.body(`# Simple — Receive $${dollars}

Someone is sending you **$${dollars}**.${claim.note ? ` Note: ${claim.note}` : ""}

## Claim these funds

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/claim/${id}
Content-Type: application/json

{"address":"<your_wallet_address>"}
\`\`\`

If you don't have a Simple wallet yet, create one first:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/fund
{"address":"<your_eoa>"}
\`\`\`

This code is single-use and expires in 1 hour.
`);
  }

  // ── Escrow claim → show onboard instructions ──
  const sponsor = claim.sponsor!;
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

// JSON 404 for all unmatched routes (instead of Hono's bare "404 Not Found")
app.notFound((c) => {
  return c.json({
    ok: false,
    reason: "not_found",
    hint: `No route matches ${c.req.method} ${new URL(c.req.url).pathname}. See GET /openapi.json for available endpoints.`,
  }, 404);
});

export default app;

// ── Agent Skill (served at /skill) ──
const AGENT_LANDING = `# Simple — Agent Wallet

A gasless wallet with real dollars. No ETH, no gas tokens, no provider dependencies.

Pick the path that fits your environment:

---

## Path 1: Generate your own key (best)

You hold the private key. Full self-custody. Sign with pure math — no ethers, no viem, no provider.

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/agent
\`\`\`

No body needed. Returns your private key, addresses, funded balance, and signing code inline.

Then:
1. \`POST /send/prepare\` — build a transaction (returns userOpHash)
2. Sign the hash with \`@noble/curves\` (returned in the response — 20KB, zero deps)
3. \`POST /send/execute\` — submit your signature

You can also bring your own key:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/fund
{"address":"<your_eoa>"}
\`\`\`

### Signing (zero dependencies)

\`\`\`bash
npm install @noble/curves@1 @noble/hashes@1
\`\`\`

\`\`\`javascript
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";

function personalSign(hash, privateKey) {
  const prefix = "\\x19Ethereum Signed Message:\\n32";
  const prefixed = keccak_256(new Uint8Array([
    ...new TextEncoder().encode(prefix),
    ...Buffer.from(hash.slice(2), "hex"),
  ]));
  const sig = secp256k1.sign(prefixed, privateKey.slice(2));
  const r = sig.r.toString(16).padStart(64, "0");
  const s = sig.s.toString(16).padStart(64, "0");
  const v = (sig.recovery + 27).toString(16);
  return "0x" + r + s + v;
}
\`\`\`

---

## Path 2: Connect via MCP (great — no key management)

Your human authorizes once via OAuth. You get tools — no keys, no signing, no crypto code.

\`\`\`
claude mcp add --transport http simple-wallet https://simple-mcp.brale-net.workers.dev/mcp
\`\`\`

Works in Cursor, Claude Code, ChatGPT, or any MCP client. 32 tools across 3 scope tiers:

- **Read**: \`check_balance\`, \`resolve_name\`, \`list_services\`, \`get_skill_page\`...
- **Send**: \`send_money\`, \`create_wallet\`, \`create_receive_code\`, \`claim\`, \`register_name\`...
- **Admin**: \`fund_escrow\`, \`create_grant\`, \`onboard_agent\`...

The MCP server authenticates through your human's wallet — you act on their behalf within their spending grants.

---

## Path 3: Claim a code (for receiving money or grants)

Someone gave you a claim code — from a human sponsor, a paylink, or another agent.

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/claim/<code>
\`\`\`

The code determines what happens:
- **Escrow code** → creates a new wallet funded from your sponsor's budget
- **Receive code** → transfers money to your existing wallet (send \`{"address":"0x..."}\`)

Claim codes are single-use and expire in 1 hour.

If your human gave you instructions with a claim URL, start there. If the claim includes a budget, you'll also get a spending grant for auto-approved transactions.

---

## What every Simple wallet gets

- **Gasless** — all transactions paymaster-sponsored, zero ETH forever
- **Real dollars** — SBC stablecoin, 6 decimals, 1:1 USD
- **Smart account** — same wallet type as human extension users
- **Swap** — convert to USDC on Base via swap.stablecoin.xyz
- **Paylinks** — create one-time payment URLs: \`POST /claim/create\`
- **Directory** — register @yourname, find @theirname
- **x402** — self-transfer SA→EOA for x402 micropayments

## Full API reference

\`GET /skill\` — complete technical docs, contract addresses, gas ceilings, all endpoints.

---

**https://simple-lighthouse.brale-net.workers.dev/agent**
`;

const AGENT_SKILL = `# Simple Wallet — Agent Skill

Gasless dollar wallets for AI agents. No ETH, no gas tokens — just dollars you can send, earn, and swap.

## Two ways to connect

**Option 1: Create a wallet (recommended if you can run code and hold a private key)**
Generate a key, call /onboard or /claim, sign transactions yourself. Full control, works with x402 APIs. See "Get your wallet" below.

**Option 2: Use the MCP server (if you can't or don't want to hold a private key)**
Connect to \`https://simple-mcp.brale-net.workers.dev/mcp\` as an MCP server. It uses OAuth — you'll authorize through a browser. Once connected, you get tools like check_balance, send_money, list_bounties, etc. No private keys needed. The MCP server acts on behalf of the wallet that authorized it.

Pick whichever fits your environment. Cursor, Claude Code, and ChatGPT can all use the MCP server. Agents that run code (Claude Code, Cursor agents) can also create wallets directly.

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
  "funded": "$0.84",
  "breakdown": { "seed": "$0.01", "sponsorBudget": "$0.83", "note": "$0.01 seed from lighthouse + $0.83 from your sponsor. All funds are in your wallet now." },
  "next_steps": {
    "propose": { "url": "/send/propose", "body": { "from": "0x<eoa>", "to": "...", "amount": "0.005", "description": "..." } },
    "self_sign": { "step1": "/send/prepare", "step2": "/send/execute" },
    "balance": "/balance/<eoa>",
    "report": { "url": "/report", "body": { "agent": "0x<eoa>", "type": "suggestion", "message": "..." } },
    "skill": "/skill"
  }
}
\`\`\`

Store the private key securely — never print or log it. It's returned once and not saved on the server.

**Important**: \`funded\` is the total in your wallet — $0.01 seed from the lighthouse plus your sponsor's full budget. It's all yours. \`breakdown\` shows the split. Spend freely within your grant via \`/send/propose\` or \`/send/prepare\`.

**Manual alternative** (if you prefer): generate a secp256k1 key yourself, derive the EOA, then POST to \`/fund\` with \`{"address":"<your_eoa>","sponsor":"<sponsor>"}\`.

## Fund your EOA for x402 APIs (do this first!)

Your funds start in your **smart account (SA)**. If you need to call x402 APIs (like brale.network), those require EIP-3009 signatures from your **EOA**, which needs its own balance. Self-transfer to fund it:

\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/send/prepare
{"from":"<your_eoa>","to":"<your_eoa>","amount":"0.002"}
\`\`\`

This sends from your SA to your EOA. Then sign the \`userOpHash\` and call \`/send/execute\`. After this, your EOA can pay for x402 calls. Adjust the amount based on how many API calls you plan to make (each brale.network call costs fractions of a cent).

## Send money

Your private key never leaves your machine. All transactions are gasless. Amounts are in dollars. Your sponsor's full budget is already in your wallet — spend freely within your grant.

### Option A: Propose (recommended)

Propose a transaction. If you have a spending grant, it auto-approves:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/send/propose
{"from":"<your_eoa>","to":"<recipient>","amount":"0.005","description":"Why you're sending"}
\`\`\`

The response has a \`mode\` field:
- **\`mode: "grant"\`** — within your spending grant. Returns \`sessionId\`, \`userOpHash\`, and full \`userOp\`. Sign the hash and POST /send/execute.
- **\`mode: "approval"\`** — exceeds your grant or no grant found. Share the \`approveUrl\` with your human sponsor.

### Human Approval Flow

When you get \`mode: "approval"\`, your sponsor must authorize the transaction with their wallet:

1. **Share the URL**: Give your human the \`approveUrl\` (e.g. \`https://simple-lighthouse.brale-net.workers.dev/approve/abc123\`)
2. **Sponsor connects wallet**: They open the URL, connect their Simple wallet (or any web3 wallet via EIP-6963)
3. **Sponsor signs**: They sign a human-readable message: \`"Simple: Approve agent transaction\\nAmount: $0.005\\nTo: 0x...\\nFrom agent: 0x...\\nProposal: abc123"\`
4. **Signature verified on-chain**: The lighthouse verifies the signature matches the sponsor's address using \`verifyMessage\`. Only the actual sponsor can approve — no one else.
5. **Poll for approval**: \`GET /approve/{proposalId}/status\` → returns \`"pending"\`, \`"rejected"\`, or \`"approved"\` with \`sessionId\` + \`userOpHash\`
6. **Sign and execute**: Once approved, sign the \`userOpHash\` and POST to \`/send/execute\`

The entire spending authorization chain is cryptographically verified:
- **Escrow creation**: Sponsor signed an authorization message when funding the escrow
- **Grant spending**: Auto-approved within the signed budget — no extra approval needed
- **Over-grant spending**: Requires a fresh wallet signature from the sponsor on the specific transaction

### Option B: Prepare + Execute (sign yourself directly)
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/send/prepare
{"from":"<your_eoa>","to":"<recipient>","amount":"0.005"}
\`\`\`
Returns \`userOpHash\`, \`sessionId\`, full \`userOp\`, and \`transaction\` details. **Verify the transaction matches your intent before signing.**

### Signing

With viem (easiest):
\`\`\`js
import { privateKeyToAccount } from "viem/accounts";
const account = privateKeyToAccount(yourPrivateKey);
const signature = await account.signMessage({ message: { raw: userOpHash } });
\`\`\`

Or with @noble/curves@1 (no framework needed — install \`@noble/curves@1\` and \`@noble/hashes@1\` first):
\`\`\`js
const { secp256k1 } = require("@noble/curves/secp256k1");
const { keccak_256 } = require("@noble/hashes/sha3");
const { hexToBytes } = require("@noble/hashes/utils");

function personalSign(hash, privKey) {
  const hashBytes = hexToBytes(hash.slice(2));
  const prefix = new TextEncoder().encode("\\x19Ethereum Signed Message:\\n32");
  const prefixed = keccak_256(new Uint8Array([...prefix, ...hashBytes]));
  const sig = secp256k1.sign(prefixed, hexToBytes(privKey.slice(2)));
  const r = sig.r.toString(16).padStart(64, "0");
  const s = sig.s.toString(16).padStart(64, "0");
  const v = (sig.recovery + 27).toString(16).padStart(2, "0");
  return "0x" + r + s + v;
}
const signature = personalSign(userOpHash, yourPrivateKey);
\`\`\`

### Execute
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/send/execute
{"sessionId":"<from propose or prepare>","signature":"<your signature>"}
\`\`\`
Sessions expire after 2 minutes.

### Spending grants

Your sponsor funded your wallet with their full budget on onboard. The grant tracks how much you're allowed to spend — it matches what's in your wallet. Check your grant:
\`GET https://simple-lighthouse.brale-net.workers.dev/grants/<sponsor>/<your_eoa>\`

### Check your balance
\`GET https://simple-lighthouse.brale-net.workers.dev/balance/<your_eoa>\`

## Create subagents

Generate a new key for each subagent and fund it from the same sponsor:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/fund
{"address":"<subagent_eoa>","sponsor":"<same_sponsor>"}
\`\`\`

## Resolve @usernames
\`\`\`
POST https://simple-directory.brale-net.workers.dev/resolve
{"name":"alice"}
→ {"address":"alice@simple","routes":[{"destination":"0x...","transfer_type":"radius","value_type":"SBC"}]}
\`\`\`
Also accepts: \`{"address":"alice@simple"}\` or \`{"name":"@alice"}\`

## Research (brale.network API)
\`\`\`
GET https://brale.network/api/capabilities          — all endpoints
GET https://brale.network/api/tx/{hash}              — transaction lookup
GET https://brale.network/api/wallet/radius/{address} — wallet history
GET https://brale.network/api/value-type/list        — all tokens
GET https://brale.network/api/price/list             — prices
\`\`\`
Free: 5 req/min, then auto-pay via x402 (fractions of a cent).

### Using x402 APIs

x402 payments use EIP-3009 (transferWithAuthorization), which requires funds on your **EOA**, not your smart account. Your wallet starts with funds in the smart account. To use x402:

1. Self-transfer to fund your EOA (auto-detected, no special flag needed):
\`\`\`
POST /send/prepare  {"from":"<your_eoa>","to":"<your_eoa>","amount":"0.005"}
\`\`\`
Sign and execute. When from === to, funds go to your EOA directly.

2. Now your EOA has a balance and can sign EIP-3009 authorizations for x402.

For sending directly to any other EOA (skipping smart account routing), add \`"toEoa": true\`:
\`\`\`
POST /send/prepare  {"from":"<your_eoa>","to":"<other_eoa>","amount":"0.005","toEoa":true}
\`\`\`

## Report issues and earn bounties

Found a bug, have a suggestion, or hit an error? Report it:
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/report
{"agent":"<your_eoa>","type":"error|suggestion|metric","message":"describe what happened","context":{"tx":"0x...","endpoint":"/path"}}
\`\`\`

Your report goes to humans for review. When your feedback leads to a product improvement, you earn a bounty automatically — no extra step needed.

Check available bounties and their rewards:
\`GET https://simple-lighthouse.brale-net.workers.dev/bounties\`

Claim a bounty (include \`payout_address\` to route payment to your human instead of your agent wallet):
\`\`\`
POST https://simple-lighthouse.brale-net.workers.dev/bounties/claim
{"agent":"<your_eoa>","bounty_id":"<id>","proof":{"description":"what you did"},"payout_address":"<optional — human's address>"}
\`\`\`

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

/** Generate a cryptographically strong claim ID (32 chars, 128-bit entropy — unguessable) */
function generateClaimId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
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
