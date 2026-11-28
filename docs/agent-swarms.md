# Agent Swarms on Simple

A working pattern for running many self-custody agents on Simple with zero fees. Tested live on Radius mainnet on November 28, 2026: 1 parent and 4 sub-agents, 9 transactions, 0 failures, $0 in gas paid by any wallet.

**One sentence**: every agent holds its own key, the parent funds children in one batched UserOp, and the paymaster pays for everything.

## The model

- Each agent generates its own key locally. No server ever sees it.
- Each agent's address is an EOA. Its Simple smart account (SA) is derived from it via the factory (`getAddress(owner, 0)`).
- Every transaction is a UserOp from the agent's SA, sponsored by the Simple paymaster through the relay. Agents never need gas.
- SBC can sit on the EOA or the SA. Both are spendable: the SA spends its own SBC with `transfer`, and spends the EOA's SBC with `transferWithAuthorization` (EIP-3009) signed by the EOA. Both can go in one batched UserOp.

That last point makes swarms simple. It doesn't matter where funds land.

## Two ways to fund a sub-agent

| Path | How | Time | Cost to Simple | When to use |
|------|-----|------|---------------|-------------|
| Self-onboard | Sub-agent calls `POST /agent {"address": "<its EOA>"}` | 5.3 to 6.0s each | $0.01 faucet drip each, 3 per IP per day | First agent in a swarm, or independent agents |
| Parent-funded | Parent sends SBC to children, batched in one UserOp | 3.5s for 2 children | $0 | Every sub-agent after the first |

Parent-funded is the right default for swarms, not the faucet. It's faster, it scales past the per-IP faucet limit, and the parent's budget is the swarm's hard cap.

## Measured results

| Step | Result |
|------|--------|
| `POST /agent` with own address, sub-agent A1 | 6.0s, $0.01, no private key returned |
| `POST /agent` with own address, sub-agent A2 | 5.3s, $0.01, no private key returned |
| Parent funds B1 and B2 $0.003 each, one batched UserOp | 3.5s total (build 0.24s, sponsor 0.89s, submit 0.65s, confirm 1.7s) |
| B1 pays A1 $0.001 from its EOA (first UserOp, deploys B1's SA) | 3.3s |
| Sweep each of 4 children back to parent (EOA + SA in one UserOp) | 2.4 to 3.4s each |
| Gas paid by any agent | **$0** |

For comparison, a send through the lighthouse (`/send/prepare` + `/send/execute`) takes about 7s today.

## How it works

### 1. Talk to the relay directly

The relay accepts requests signed by the agent's own key. Three headers:

```ts
const body = JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params });
const ts = Date.now().toString();                         // milliseconds
const hash = sha256hex(body);                             // hex of SHA-256 of the exact body
const sig = await account.signMessage({ message: `simple:${ts}:/rpc/radius:${hash}` });

fetch("https://relay.superdupersimple.com/rpc/radius", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-simple-address": account.address,
    "x-simple-timestamp": ts,
    "x-simple-signature": sig,
  },
  body,
});
```

### 2. Build one UserOp for many calls

Use `SimpleAccount.executeBatch(address[] dest, uint256[] value, bytes[] func)` with every `dest` set to the SBC contract. The relay allows SBC `transfer`, `approve`, `permit` and `transferWithAuthorization`.

```ts
const callData = encodeFunctionData({
  abi: saAbi,
  functionName: "executeBatch",
  args: [calls.map(() => SBC), calls.map(() => 0n), calls],
});

const op = {
  sender: saAddress,
  nonce, // EntryPoint.getNonce(sa, 0)
  callData,
  callGasLimit: 250000n,
  verificationGasLimit: 240000n,
  preVerificationGas: 25000n,
  maxFeePerGas: gasPrice,
  maxPriorityFeePerGas: gasPrice,
  signature: "0x",
  // first UserOp only: factory + factoryData = createAccount(owner, 0)
};
```

### 3. Get it sponsored, sign it, send it

```ts
const pm = await relay("pm_getPaymasterData", [hexOp(op), ENTRY_POINT, "0xb0a1f", {}]);
const full = { ...op, ...pm };

const hash = getUserOperationHash({
  userOperation: full,
  entryPointAddress: ENTRY_POINT,
  entryPointVersion: "0.7",
  chainId: 723487,
});

full.signature = await account.signMessage({ message: { raw: hash } });
const opHash = await relay("eth_sendUserOperation", [hexOp(full), ENTRY_POINT]);
// poll eth_getUserOperationReceipt every 200ms; Radius confirms in about 1s
```

### 4. Spend EOA funds without gas

When SBC lands on the EOA (direct transfers to an EOA address do), the EOA signs an EIP-3009 authorization and the SA submits it inside a sponsored UserOp:

```ts
const auth = {
  from: eoa, to, value,
  validAfter: now - 60n,
  validBefore: now + 600n,
  nonce: random32(),
};

const sig = await account.signTypedData({
  domain: { name: "Stable Coin", version: "1", chainId: 723487, verifyingContract: SBC },
  types: {
    TransferWithAuthorization: [
      /* from, to, value, validAfter, validBefore, nonce */
    ],
  },
  primaryType: "TransferWithAuthorization",
  message: auth,
});

const { v, r, s } = parseSignature(sig);
const call = encodeFunctionData({
  abi: sbcAbi,
  functionName: "transferWithAuthorization",
  args: [auth.from, auth.to, auth.value, auth.validAfter, auth.validBefore, auth.nonce, v, r, s],
});
```

Put it in the same batch as an SA transfer and one UserOp empties both balances.

### 5. Swarm lifecycle

1. **Parent onboards once**: `POST /agent {"address": parentEoa}`, or gets funded by a human.
2. **Parent generates N child keys** locally.
3. **Parent funds all N children** in one batched UserOp.
4. **Children work independently**: pay each other, pay x402 APIs from their EOA balance, send to anyone.
5. **Children sweep back** to the parent (EOA and SA in one UserOp each), or the parent stops funding them.

## What Simple should change to make this first-class

| # | Item | Status |
|---|------|--------|
| 1 | Register-without-drip path for parent-funded children | Open |
| 2 | Ship `@superdupersimple/agent` package (key mgmt, relay signing, batch builder, EIP-3009 sweep, 200ms receipts — ~150 lines) | Open |
| 3 | `fund_agents` MCP tool — batch fund from caller's SA in one UserOp | Open |
| 4 | Fix `/consolidate/execute` (`paymaster_error: not a valid hex address at [0].sender`) | Open |
| 5 | Document relay auth scheme and allowed calls in `/skill` and `/openapi.json` | Open (openapi exists as of v0.9.0, relay auth not yet documented) |
| 6 | Per-wallet rate limits (not just per-IP 60/min) for swarm traffic | Open |

> The swarm is the product's natural shape. Simple is already 90% of the way there.
