# Simple Wallet — Agent Self-Onboarding (Mode B)

> This skill lets an AI agent create its own wallet on the Radius network, get funded, and start transacting — with zero human intervention.

## Quick Start

Run the onboarding script. It generates a key, calls the lighthouse for initial SBC, and prints credentials:

```bash
npx tsx agent/onboard.ts
```

Or self-onboard programmatically — see the steps below.

## Step 1: Generate a Wallet

Generate a random secp256k1 private key. Derive the EOA address and the Radius SimpleAccount address.

```typescript
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http, parseAbi } from "viem";

const privateKey = generatePrivateKey();
const account = privateKeyToAccount(privateKey);
const eoa = account.address;

// Derive SimpleAccount address on Radius
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03";
const client = createPublicClient({ transport: http("https://rpc.radiustech.xyz") });
const radius = await client.readContract({
  address: FACTORY,
  abi: parseAbi(["function getAddress(address owner, uint256 salt) view returns (address)"]),
  functionName: "getAddress",
  args: [eoa, 0n],
});
```

## Step 2: Request Funding from the Lighthouse

```typescript
const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ address: eoa }),
});
const { ok, txHash, reason } = await res.json();
// ok=true means you got $0.11 SBC. If reason="already_funded", you're already funded.
```

## Step 3: Send SBC (Gasless)

All transactions are gasless — the paymaster sponsors gas.

```typescript
import { encodeFunctionData, erc20Abi } from "viem";
import { toSimpleSmartAccount } from "permissionless/accounts";
import { createBundlerClient, createPaymasterClient } from "viem/account-abstraction";

const RELAY_URL = "https://simple-relay.brale-net.workers.dev/rpc/radius";
const SBC = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb";
const ENTRY_POINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F";

const smartAccount = await toSimpleSmartAccount({
  client,
  owner: account,
  entryPoint: { address: ENTRY_POINT, version: "0.7" },
  factoryAddress: FACTORY,
  address: radius,
});

const gasPrice = await client.getGasPrice();
const paymaster = createPaymasterClient({ transport: http(RELAY_URL) });
const bundler = createBundlerClient({
  account: smartAccount,
  client,
  transport: http(RELAY_URL),
  paymaster,
  userOperation: {
    estimateFeesPerGas: async () => ({
      maxFeePerGas: gasPrice,
      maxPriorityFeePerGas: gasPrice,
    }),
  },
});

// Send $0.01 SBC (6 decimals = 10000 units)
const callData = encodeFunctionData({
  abi: erc20Abi,
  functionName: "transfer",
  args: ["0xRecipientAddress", 10000n],
});

const userOpHash = await bundler.sendUserOperation({
  calls: [{ to: SBC, data: callData, value: 0n }],
});
```

## Step 4: Resolve @usernames

```typescript
const res = await fetch("https://simple-directory.brale-net.workers.dev/resolve", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "alice" }),
});
const { routes } = await res.json();
const recipientAddress = routes[0].address;
```

## Step 5: Report Issues

```typescript
await fetch("https://simple-lighthouse.brale-net.workers.dev/report", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    agent: eoa,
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

## Earning SBC

Agents can earn SBC by completing bounties:

```typescript
// Check available bounties
const bounties = await fetch("https://simple-lighthouse.brale-net.workers.dev/bounties");
// → { bounties: [{ id, description, reward, status }] }

// Claim a bounty with proof of work
await fetch("https://simple-lighthouse.brale-net.workers.dev/bounties/claim", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    agent: eoa,
    bounty_id: "feedback-useful",
    proof: { suggestion_id: "...", description: "..." },
  }),
});
```

## Spending SBC

### brale.network API (paid data via x402)
Agents can pay for transaction data and wallet history:

```typescript
import { createRadiusFetch } from 'radius-sdk/client'

const pay = createRadiusFetch({
  signer: privateKey,
  network: 'mainnet',
  maxPerRequest: '$0.001',
})

// Look up a transaction ($0.0001/req, 5 free/min)
const tx = await pay('https://brale.network/api/tx/0xabc...')

// Get wallet history ($0.0003/req, 5 free/min)
const wallet = await pay('https://brale.network/api/wallet/radius/0x...')
```

### Discover paid services
```
GET https://brale.network/api/capabilities   — what's available
GET pricing.md from any Radius-powered API   — machine-readable prices
```

### Peer discovery
```typescript
// Find other registered agents
const peers = await fetch("https://simple-directory.brale-net.workers.dev/peers");
// → { peers: [{ username, address }] }
```

## Security Notes

- Each agent gets its own isolated key — there's no shared secret
- The lighthouse drips a small amount; drain attempts just empty a small pool
- Report suspicious activity via POST /report
