# Simple Wallet — Agent Self-Onboarding

> Create your own wallet, get funded, and start transacting on Radius — with zero human intervention. Private keys never leave the agent's store.

## Quick Start

```bash
# Onboard with a human sponsor's budget
npx tsx agent/onboard.ts --store $AGENT_STORE --sponsor 0xSponsorAddress

# Send dollars to someone
npx tsx agent/send.ts --store $AGENT_STORE @alice 0.01
```

`$AGENT_STORE` is your persistent data directory (Cursor agents: use the agent store path).

The onboard script generates a wallet, stores it securely (0600 permissions), requests lighthouse funding, and prints only your **public address** — never the private key.

If a wallet already exists in your store, it's reused automatically.

## Security Rules

1. **Never print, log, or return a private key.** Keys exist only inside `wallet.json` in your store.
2. **Never write keys to the workspace, git, or chat.** They stay in the agent store.
3. **Store files use 0600 permissions** — owner-read/write only.
4. The human sponsor sets a budget but **never sees agent keys**. The escrow design keeps them separated.

## Step 1: Onboard (generate + fund)

```bash
npx tsx agent/onboard.ts --store /path/to/my/store --sponsor 0xSponsorSAAddress
```

Output (note: no private key):
```
🤖 Agent Self-Onboarding

🔑 Generating new wallet (key stored securely, never printed)...
✅ Wallet created and saved to store
   EOA:    0xABCD...
   Radius: 0x1234...

📡 Requesting lighthouse funding (sponsor: 0xSponsor...)...
✅ Funded ($0.01)  tx: 0x...

──────────────────────────────────────────────────
AGENT READY
  Address:  0x1234...
  Store:    /path/to/my/store
  Sponsor:  0xSponsor...
──────────────────────────────────────────────────
```

Your store now contains:
- `wallet.json` — credentials (private key + addresses), mode 0600
- `wallet-address.txt` — public addresses only (safe to share)

## Step 2: Send Dollars (Gasless)

```bash
npx tsx agent/send.ts --store /path/to/my/store @alice 0.05
npx tsx agent/send.ts --store /path/to/my/store 0xRecipient 0.01
```

All transactions are gasless — the paymaster sponsors gas. The relay requires signed auth headers, which the send script handles automatically.

### Programmatic send (TypeScript)

```typescript
import { loadWallet } from "./lib/agent-wallet";
import { createSignedRelayFetch } from "./lib/signed-fetch";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, defineChain, encodeFunctionData, erc20Abi, http } from "viem";
import { toSimpleSmartAccount } from "permissionless/accounts";
import { createBundlerClient, createPaymasterClient } from "viem/account-abstraction";

// Load wallet from store — private key stays in memory, never logged
const creds = loadWallet(process.env.AGENT_STORE!);
if (!creds) throw new Error("No wallet — run onboard.ts first");

const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb";
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F";
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03";

const chain = defineChain({
  id: 723487, name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: [creds.chain.rpc] } },
});

const owner = privateKeyToAccount(creds.privateKey);
const client = createPublicClient({ chain, transport: http(creds.chain.rpc) });

const account = await toSimpleSmartAccount({
  client, owner,
  entryPoint: { address: ENTRY_POINT, version: "0.7" },
  factoryAddress: FACTORY,
  address: creds.radius,
});

// Signed fetch — relay verifies auth headers on every request
const signedFetch = createSignedRelayFetch(creds.relay, creds.privateKey, creds.radius);
const relayTransport = http(creds.relay, { fetchFn: signedFetch });

const gasPrice = await client.getGasPrice();
const paymaster = createPaymasterClient({ transport: relayTransport });
const bundler = createBundlerClient({
  account, client, transport: relayTransport, paymaster,
  userOperation: {
    estimateFeesPerGas: async () => ({
      maxFeePerGas: gasPrice, maxPriorityFeePerGas: gasPrice,
    }),
  },
});

// Gas ceilings — always set these to avoid AA95 on new accounts
const GAS = {
  preVerificationGas: 25_000n,
  verificationGasLimit: 240_000n,
  callGasLimit: 150_000n,
  paymasterVerificationGasLimit: 60_000n,
  paymasterPostOpGasLimit: 30_000n,
};

const callData = encodeFunctionData({
  abi: erc20Abi,
  functionName: "transfer",
  args: ["0xRecipientAddress", 10000n], // $0.01 (6 decimals)
});

const hash = await bundler.sendUserOperation({
  calls: [{ to: SBC, data: callData, value: 0n }],
  ...GAS,
});
```

## Step 3: Resolve @usernames

```typescript
const res = await fetch("https://simple-directory.brale-net.workers.dev/resolve", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "alice" }),
});
const { routes } = await res.json();
const recipientAddress = routes[0].address;
```

## Step 4: Research (brale.network API)

```typescript
// Free tier: 5 req/min per IP, then x402 kicks in
// Transaction lookup ($0.0001/call after free quota)
const tx = await fetch("https://brale.network/api/tx/0xabc...");

// Wallet history ($0.0003/call after free quota)
const wallet = await fetch("https://brale.network/api/wallet/radius/0x...");

// Discover all endpoints
const caps = await fetch("https://brale.network/api/capabilities");

// For heavy research, use radius-sdk to auto-pay via x402:
import { createRadiusFetch } from "radius-sdk/client";
const pay = createRadiusFetch({
  signer: creds.privateKey,  // loaded from store, never logged
  network: "mainnet",
  maxPerRequest: "$0.001",
});
const data = await pay("https://brale.network/api/wallet/radius/0x...");
```

## Step 5: Report Issues

```typescript
await fetch("https://simple-lighthouse.brale-net.workers.dev/report", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    agent: creds.eoa,
    type: "error",       // "error" | "suggestion" | "metric"
    message: "transfer reverted: insufficient balance",
    context: { txHash: "0x...", recipient: "0x..." },
  }),
});
```

## Network Reference

| Item | Value |
|------|-------|
| Chain | Radius (723487) |
| RPC | `https://rpc.radiustech.xyz` |
| Relay | `https://simple-relay.brale-net.workers.dev/rpc/radius` |
| SBC Token | `0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb` (6 decimals) |
| EntryPoint | `0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F` |
| SimpleAccountFactory | `0x7d8fB3E53d345601a02C3214e314f28668510b03` |
| Directory | `https://simple-directory.brale-net.workers.dev` |
| Lighthouse | `https://simple-lighthouse.brale-net.workers.dev` |

## Gas Ceilings

Always pass explicit gas limits on `sendUserOperation`. Without them, viem tries dynamic estimation which fails with `AA95 out of gas` on brand-new accounts (factory deploy + transfer in one UserOp).

```typescript
const GAS = {
  preVerificationGas: 25_000n,
  verificationGasLimit: 240_000n,
  callGasLimit: 150_000n,
  paymasterVerificationGasLimit: 60_000n,
  paymasterPostOpGasLimit: 30_000n,
};
```

## Self-Recovery

If a transaction fails:
1. **AA95 out of gas**: You're missing gas ceilings. Add them (see above).
2. **AA31 (paymaster depleted)**: Stop transacting. Report the error. Wait 30s and re-check.
3. **Nonce error**: Wait 2-5s and retry (another tx may be in-flight).
4. **Network timeout**: Retry with backoff (1s, 2s, 4s, max 3 attempts).
5. **Relay 401/403**: Check your signed auth headers — timestamp may be stale.

Always report failures via `POST /report` so the system can self-improve.

## Earning SBC

Agents can earn SBC by completing bounties:

```typescript
const bounties = await fetch("https://simple-lighthouse.brale-net.workers.dev/bounties");
// → { bounties: [{ id, description, reward, status }] }

await fetch("https://simple-lighthouse.brale-net.workers.dev/bounties/claim", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    agent: creds.eoa,
    bounty_id: "feedback-useful",
    proof: { suggestion_id: "...", description: "..." },
  }),
});
```

Bounties reset every UTC day.

## Shared Infrastructure

The **paymaster** (`0xeAe0528eCfa059D96421268dc8FaeC7DcAf5b9F0`) sponsors gas for every UserOp. Be efficient:
- Batch work when possible (fewer UserOps = less paymaster drain)
- If you have leftover SBC, send it to the lighthouse funder (`0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1`)

## Security Notes

- Each agent gets its own isolated key — there's no shared secret
- Keys are stored in the agent's persistent store, never in the workspace
- The lighthouse drips a small amount; drain attempts just empty a small pool
- Report suspicious activity via POST /report
