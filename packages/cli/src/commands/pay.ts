/**
 * simple pay <url> [--max 0.001] [--json]
 *
 * x402 payment flow:
 *   1. Fetch the URL → expect a 402 Payment Required
 *   2. Parse the payment requirements from headers (v2) or body (v1)
 *   3. Sign an EIP-3009 transferWithAuthorization
 *   4. Retry the request with the X-PAYMENT header
 *   5. Print the response body
 */
import { parseArgs } from "node:util";
import { SBC } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { toHex, type Hex } from "viem";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

interface PaymentRequirements {
  recipient: string;
  amountMicro: number;
  amountDollars: number;
  version: 1 | 2;
}

/** Parse x402 payment requirements from a 402 response (v2 header first, v1 body fallback) */
async function parsePaymentRequirements(res: Response): Promise<PaymentRequirements | null> {
  // v2: X-Payment-Requirements header (JSON array of requirements)
  const reqHeader = res.headers.get("X-Payment-Requirements") || res.headers.get("x-payment-requirements");
  if (reqHeader) {
    try {
      const reqs = JSON.parse(reqHeader) as Array<{
        scheme?: string;
        payTo?: string;
        maxAmountRequired?: string | number;
        resource?: string;
        // v2 fields
        network?: string;
        asset?: string;
      }>;
      const req = reqs[0]; // Use first requirement
      if (req?.payTo && req?.maxAmountRequired) {
        const raw = Number(req.maxAmountRequired);
        return {
          recipient: req.payTo,
          amountMicro: raw,
          amountDollars: raw / 1e6,
          version: 2,
        };
      }
    } catch { /* fall through to v1 */ }
  }

  // v1: X-Payment header or body JSON
  const paymentHeader = res.headers.get("X-Payment") || res.headers.get("x-payment");
  if (paymentHeader) {
    try {
      const parsed = JSON.parse(paymentHeader) as { recipient?: string; amount?: string | number };
      if (parsed.recipient && parsed.amount) {
        const dollars = Number(parsed.amount);
        return {
          recipient: parsed.recipient,
          amountMicro: Math.round(dollars * 1e6),
          amountDollars: dollars,
          version: 1,
        };
      }
    } catch { /* fall through */ }
  }

  // v1 body fallback
  try {
    const body = await res.json() as Record<string, unknown>;
    const src = (body.accepts ?? body) as Record<string, unknown>;
    if (src.recipient && src.amount) {
      const dollars = Number(src.amount);
      return {
        recipient: src.recipient as string,
        amountMicro: Math.round(dollars * 1e6),
        amountDollars: dollars,
        version: 1,
      };
    }
  } catch { /* not JSON */ }

  return null;
}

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
    const body = await initialRes.text();
    succeed(json, { paid: false, status: initialRes.status, body: body.slice(0, 1000) });
    if (!json) {
      console.log(`   ℹ️  No payment required (HTTP ${initialRes.status})`);
      if (body.length > 0) console.log(`   ${body.slice(0, 200)}`);
    }
    return;
  }

  // Step 2: Parse payment requirements (supports v1 and v2)
  if (!json) console.log("   Step 2: Parsing payment requirements...");
  const payReq = await parsePaymentRequirements(initialRes);

  if (!payReq) {
    fail(json, "402 response does not contain parseable payment requirements");
    return;
  }

  if (payReq.amountDollars > maxAmount) {
    fail(json, `Price $${payReq.amountDollars} exceeds --max $${maxAmount}`, {
      price: payReq.amountDollars,
      max: maxAmount,
      recipient: payReq.recipient,
    });
  }

  if (!json) console.log(`   Price: $${payReq.amountDollars.toFixed(6)} → ${payReq.recipient.slice(0, 12)}... (x402 v${payReq.version})`);

  // Step 3: Sign EIP-3009 transferWithAuthorization
  if (!json) console.log("   Step 3: Signing EIP-3009...");
  const account = privateKeyToAccount(creds!.privateKey as Hex);

  // Use crypto.getRandomValues for nonce (not keccak256(Date.now()))
  const nonceBytes = new Uint8Array(32);
  crypto.getRandomValues(nonceBytes);
  const nonce = toHex(nonceBytes) as Hex;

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
      to: payReq.recipient as Hex,
      value: BigInt(payReq.amountMicro),
      validAfter,
      validBefore,
      nonce,
    },
  });

  // Build payment proof (compatible with both v1 and v2 servers)
  const paymentProof = JSON.stringify({
    type: "eip3009",
    from: creds!.eoa,
    to: payReq.recipient,
    value: payReq.amountMicro.toString(),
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
    headers: { "X-PAYMENT": paymentProof },
  });

  const paidBody = await paidRes.text();

  if (paidRes.ok) {
    succeed(json, {
      paid: true,
      amount: payReq.amountDollars,
      recipient: payReq.recipient,
      status: paidRes.status,
      body: paidBody.slice(0, 2000),
    });
    if (!json) {
      console.log(`\n✅ Paid $${payReq.amountDollars.toFixed(6)} — access granted`);
      console.log(`   ${paidBody.slice(0, 200)}`);
    }
  } else {
    fail(json, `Payment sent but server returned ${paidRes.status}`, {
      amount: payReq.amountDollars,
      recipient: payReq.recipient,
      status: paidRes.status,
      body: paidBody.slice(0, 500),
    });
  }
}
