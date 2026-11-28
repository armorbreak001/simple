/**
 * simple pay <url> [--max 0.001] [--json]
 *
 * x402 payment flow:
 *   1. Fetch the URL → expect a 402 Payment Required
 *   2. Parse the payment requirements from the `payment-required` header (base64 JSON)
 *   3. Find a Radius SBC payment option from the `accepts` array
 *   4. Sign an EIP-3009 transferWithAuthorization
 *   5. Retry the request with the `PAYMENT-SIGNATURE` header (base64 JSON)
 *   6. Print the response body
 */
import { parseArgs } from "node:util";
import { SBC } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { toHex, type Hex } from "viem";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

interface AcceptedPayment {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: { name?: string; version?: string };
}

interface PaymentRequirements {
  x402Version?: number;
  resource?: { url?: string; description?: string };
  accepts: AcceptedPayment[];
  error?: string;
}

interface ParsedPayment {
  recipient: string;
  amountRaw: bigint;
  amountDollars: number;
  network: string;
  asset: string;
  domainName: string;
  domainVersion: string;
  chainId: number;
}

/** Decode the payment-required header (base64 JSON) and find a Radius SBC option */
function parsePaymentRequired(headerValue: string): ParsedPayment | null {
  let decoded: string;
  try {
    decoded = atob(headerValue);
  } catch {
    // Maybe it's raw JSON (not base64)
    decoded = headerValue;
  }

  let requirements: PaymentRequirements;
  try {
    requirements = JSON.parse(decoded);
  } catch {
    return null;
  }

  if (!requirements.accepts?.length) return null;

  // Prefer Radius (eip155:723487), fall back to first option
  const radiusOption = requirements.accepts.find(
    (a) => a.network === "eip155:723487" && a.asset?.toLowerCase() === SBC.toLowerCase(),
  );
  const option = radiusOption ?? requirements.accepts[0];
  if (!option.payTo || !option.amount) return null;

  // Parse chain ID from network string "eip155:{chainId}"
  const chainId = parseInt(option.network?.split(":")[1] ?? "723487", 10);
  const amountRaw = BigInt(option.amount);

  return {
    recipient: option.payTo,
    amountRaw,
    amountDollars: Number(amountRaw) / 1e6,
    network: option.network,
    asset: option.asset,
    domainName: option.extra?.name ?? "Stable Coin",
    domainVersion: option.extra?.version ?? "1",
    chainId,
  };
}

/** Also try legacy header names (X-Payment-Requirements, X-Payment) for non-x402v2 servers */
function parseLegacyHeaders(res: Response): ParsedPayment | null {
  // Legacy v2: X-Payment-Requirements (raw JSON array)
  const xPayReq = res.headers.get("X-Payment-Requirements") || res.headers.get("x-payment-requirements");
  if (xPayReq) {
    try {
      const reqs = JSON.parse(xPayReq) as Array<{
        payTo?: string; maxAmountRequired?: string | number; amount?: string;
        network?: string; asset?: string; extra?: { name?: string; version?: string };
      }>;
      const req = reqs[0];
      if (req?.payTo && (req?.maxAmountRequired || req?.amount)) {
        const raw = BigInt(String(req.maxAmountRequired ?? req.amount));
        const chainId = parseInt(req.network?.split(":")[1] ?? "723487", 10);
        return {
          recipient: req.payTo,
          amountRaw: raw,
          amountDollars: Number(raw) / 1e6,
          network: req.network ?? `eip155:${chainId}`,
          asset: req.asset ?? SBC,
          domainName: req.extra?.name ?? "Stable Coin",
          domainVersion: req.extra?.version ?? "1",
          chainId,
        };
      }
    } catch { /* fall through */ }
  }
  return null;
}

export async function pay(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple pay <url> [options]

  Pay for x402 API access. Fetches the URL, parses the 402 payment
  requirements, signs an EIP-3009 transfer, and retries with payment.

  OPTIONS
    --max <amount>  Maximum price in dollars (default: 0.01)
    --json          Machine-readable JSON output
    --store <path>  Override wallet store

  EXAMPLES
    simple pay https://api.example.com/data --max 0.001
    simple pay https://brale.network/tx/0xabc --max 0.005
`);
    return;
  }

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

  // Step 2: Parse payment requirements
  if (!json) console.log("   Step 2: Parsing payment requirements...");

  // Try x402 v2 format first (base64 `payment-required` header)
  let payReq: ParsedPayment | null = null;
  const paymentRequiredHeader = initialRes.headers.get("payment-required") || initialRes.headers.get("Payment-Required");
  if (paymentRequiredHeader) {
    payReq = parsePaymentRequired(paymentRequiredHeader);
  }
  // Fall back to legacy headers
  if (!payReq) {
    payReq = parseLegacyHeaders(initialRes);
  }

  if (!payReq) {
    fail(json, "402 response does not contain parseable payment requirements");
    return;
  }

  if (payReq.amountDollars > maxAmount) {
    fail(json, `Price $${payReq.amountDollars.toFixed(6)} exceeds --max $${maxAmount}`, {
      price: payReq.amountDollars,
      max: maxAmount,
      recipient: payReq.recipient,
    });
  }

  if (!json) console.log(`   Price: $${payReq.amountDollars.toFixed(6)} → ${payReq.recipient.slice(0, 12)}... (${payReq.network})`);

  // Step 3: Sign EIP-3009 transferWithAuthorization
  if (!json) console.log("   Step 3: Signing EIP-3009...");
  const account = privateKeyToAccount(creds!.privateKey as Hex);

  const nonceBytes = new Uint8Array(32);
  crypto.getRandomValues(nonceBytes);
  const nonce = toHex(nonceBytes) as Hex;

  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);

  const signature = await account.signTypedData({
    domain: {
      name: payReq.domainName,
      version: payReq.domainVersion,
      chainId: BigInt(payReq.chainId),
      verifyingContract: payReq.asset as Hex,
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
      from: creds!.eoa as Hex,
      to: payReq.recipient as Hex,
      value: payReq.amountRaw,
      validAfter,
      validBefore,
      nonce,
    },
  });

  // Build payment payload (x402 v2 format — base64-encoded JSON)
  // #32: Use the correct header name and payload structure for x402 v2
  const paymentPayload = {
    x402Version: 2,
    scheme: "exact",
    network: payReq.network,
    payload: {
      signature,
      authorization: {
        from: creds!.eoa,
        to: payReq.recipient,
        value: payReq.amountRaw.toString(),
        validAfter: "0",
        validBefore: validBefore.toString(),
        nonce,
      },
    },
  };
  const paymentHeaderValue = btoa(JSON.stringify(paymentPayload));

  // Step 4: Retry with payment
  // Try multiple header names for compatibility — servers may expect different ones
  if (!json) console.log("   Step 4: Retrying with payment...");
  const paidRes = await fetch(url, {
    headers: {
      "X-PAYMENT": paymentHeaderValue,
      "Payment": paymentHeaderValue,
      "PAYMENT-SIGNATURE": paymentHeaderValue,
    },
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
    // Show the server error body so agents can debug (#33)
    const errorDetail = paidBody.length > 0 ? `: ${paidBody.slice(0, 200)}` : "";
    fail(json, `Payment rejected (${paidRes.status})${errorDetail}`, {
      amount: payReq.amountDollars,
      recipient: payReq.recipient,
      status: paidRes.status,
      body: paidBody.slice(0, 500),
    });
  }
}
