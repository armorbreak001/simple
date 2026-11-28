/**
 * simple pay <url> [--max 0.001] [--json]
 *
 * x402 payment flow:
 *   1. Fetch the URL → expect a 402 Payment Required
 *   2. Parse the payment requirements from the response
 *   3. Sign an EIP-3009 transferWithAuthorization
 *   4. Retry the request with the payment header
 *   5. Print the response body and settlement tx
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL, SBC, RADIUS_RPC, RELAY_URL } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, erc20Abi, http, keccak256, toHex, type Hex } from "viem";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function pay(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      max: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const maxAmount = values.max ? Number(values.max) : 0.01;
  const url = positionals[0];

  if (!url) fail(json, "Usage: simple pay <url> [--max 0.001]");

  const creds = loadCredentials(store);
  if (!creds) fail(json, "No wallet found. Run 'simple onboard' first.");

  if (!json) console.log(`💳 Paying for access: ${url}\n`);

  // Step 1: Initial fetch
  if (!json) console.log("   Step 1: Fetching...");
  const initialRes = await fetch(url);

  if (initialRes.status !== 402) {
    // No payment required — just return the content
    const body = await initialRes.text();
    succeed(json, { paid: false, status: initialRes.status, body: body.slice(0, 1000) });
    console.log(`   ℹ️  No payment required (HTTP ${initialRes.status})`);
    if (body.length > 0) console.log(`   ${body.slice(0, 200)}`);
    return;
  }

  // Step 2: Parse 402 response
  if (!json) console.log("   Step 2: Parsing payment requirements...");

  // Try to parse x402 payment requirements from headers or body
  const paymentHeader = initialRes.headers.get("X-Payment") || initialRes.headers.get("x-payment");
  let paymentReq: { recipient: string; amount: string; token?: string; chain?: number; network?: string } | null = null;

  if (paymentHeader) {
    try { paymentReq = JSON.parse(paymentHeader); } catch { /* try body */ }
  }

  if (!paymentReq) {
    try {
      const body402 = await initialRes.json() as Record<string, unknown>;
      if (body402.recipient || body402.accepts) {
        paymentReq = ((body402.accepts ?? body402) as unknown) as typeof paymentReq;
      }
    } catch { /* not JSON */ }
  }

  if (!paymentReq?.recipient || !paymentReq?.amount) {
    fail(json, "402 response does not contain parseable payment requirements");
  }

  const amountMicro = Math.round(Number(paymentReq!.amount) * 1e6);
  const amountDollars = amountMicro / 1e6;

  if (amountDollars > maxAmount) {
    fail(json, `Price $${amountDollars} exceeds --max $${maxAmount}`, {
      price: amountDollars,
      max: maxAmount,
      recipient: paymentReq!.recipient,
    });
  }

  if (!json) console.log(`   Price: $${amountDollars.toFixed(6)} → ${paymentReq!.recipient.slice(0, 12)}...`);

  // Step 3: Sign EIP-3009 transferWithAuthorization
  if (!json) console.log("   Step 3: Signing EIP-3009...");
  const account = privateKeyToAccount(creds!.privateKey as Hex);
  const nonce = keccak256(toHex(Date.now()));
  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);

  const signature = await account.signTypedData({
    domain: {
      name: "Stable Coin",
      version: "1",
      chainId: BigInt(creds!.chain.id),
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
      from: creds!.eoa,
      to: paymentReq!.recipient as Hex,
      value: BigInt(amountMicro),
      validAfter,
      validBefore,
      nonce,
    },
  });

  // Build the payment proof
  const paymentProof = JSON.stringify({
    type: "eip3009",
    from: creds!.eoa,
    to: paymentReq!.recipient,
    value: amountMicro.toString(),
    validAfter: "0",
    validBefore: validBefore.toString(),
    nonce,
    signature,
    token: SBC,
    chainId: creds!.chain.id,
  });

  // Step 4: Retry with payment
  if (!json) console.log("   Step 4: Retrying with payment...");
  const paidRes = await fetch(url, {
    headers: { "X-Payment": paymentProof },
  });

  const paidBody = await paidRes.text();

  if (paidRes.ok) {
    succeed(json, {
      paid: true,
      amount: amountDollars,
      recipient: paymentReq!.recipient,
      status: paidRes.status,
      body: paidBody.slice(0, 2000),
    });
    console.log(`\n✅ Paid $${amountDollars.toFixed(6)} — access granted`);
    console.log(`   ${paidBody.slice(0, 200)}`);
  } else {
    fail(json, `Payment sent but server returned ${paidRes.status}`, {
      amount: amountDollars,
      recipient: paymentReq!.recipient,
      status: paidRes.status,
      body: paidBody.slice(0, 500),
    });
  }
}
