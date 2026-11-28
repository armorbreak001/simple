# Swarm Roadmap — Solutions for Issues #1–#6

Research completed November 27, 2026. Each issue includes root cause, proposed solution, affected files, estimated complexity, and implementation notes.

---

## Issue #1/#2 — Register-without-drip path for parent-funded agents

**Problem**: When a parent funds a child agent via batched UserOp, the child's EOA has SBC but no SA registration in KV. The `/balance` endpoint tells them to call `POST /agent` which pulls another $0.01 from the faucet unnecessarily. The dedup key `funded:{eoa}` blocks a second call, so the agent is stuck in a limbo: unregistered but unfundable.

**Root cause**: `POST /agent` (line 468) always goes through the faucet drip path. There's no way to register an address that already has funds without also requesting a drip.

**Solution**: Add `POST /agent/register` — a zero-cost registration endpoint.

```
POST /agent/register
{"address": "0x...", "proof": "parent-funded"}
```

**Logic**:
1. Validate the address is a valid 0x hex.
2. Derive the SA via the factory.
3. Check if the SA already has an SBC balance > 0 on-chain (`getSbcBalance`). If zero, reject — this prevents abuse (can't register empty wallets to bypass the faucet).
4. Set `funded:{eoa}` in KV (so `/balance` knows them).
5. Return `{ ok: true, wallet: { eoa, smartAccount }, funded: "$X.XX" }` — same shape as `POST /agent` minus `privateKey` and `txHash`.
6. No rate limiting needed (no faucet spend), but add a basic per-IP limit (e.g., 20/day) to prevent KV spam.

**Also update**:
- `/balance/{eoa}` — remove the "Use POST /agent" hint when the SA already has a balance. Instead say "Your wallet is active. Use POST /agent/register to register it."
- AGENT_SKILL — document the new endpoint.
- OpenAPI spec — add the path.
- MCP — add `register_agent` tool.

**Files**: `workers/lighthouse/src/index.ts`, `workers/mcp/src/tools/send.ts`
**Complexity**: Small — ~40 lines of new handler code, plus docs updates.
**Tests**: 4 — valid registration, already-registered, zero-balance rejection, rate limit.

---

## Issue #3 — Ship `@superdupersimple/agent` package

**Problem**: The working swarm code is scattered across `agent/swarm-batch.ts`, `agent/lib/signed-fetch.ts`, `agent/lib/agent-wallet.ts`, and `agent/send.ts`. Each script duplicates constants, relay auth, gas ceilings, and receipt polling.

**What exists today** (in `agent/`):
- `lib/agent-wallet.ts` — key gen, save/load from filesystem (122 lines)
- `lib/signed-fetch.ts` — relay auth wrapper (67 lines)
- `send.ts` — CLI send script (173 lines)
- `swarm-batch.ts` — full swarm runner (411 lines)
- `agent.test.ts` — 18 tests for core flows

**Solution**: Create `packages/agent/` as a publishable package. Extract the shared primitives into clean, documented modules.

**Package structure**:
```
packages/agent/
  package.json        # @superdupersimple/agent, type: module, exports
  src/
    index.ts          # Re-exports everything
    wallet.ts         # generateWallet(), deriveAddress() — from agent-wallet.ts
    relay.ts          # createSignedFetch() — from signed-fetch.ts
    send.ts           # sendSbc(), sendBatch() — from swarm-batch.ts sendSbc()
    sweep.ts          # sweepEoaToSa() — EIP-3009 transferWithAuthorization builder
    receipts.ts       # waitForReceipt() — 200ms polling with timeout
    constants.ts      # SBC, ENTRY_POINT, FACTORY, chain config, gas ceilings
    types.ts          # AgentCredentials, SendResult, SweepResult
  tsconfig.json
```

**Key design decisions**:
- **No filesystem deps**: Remove `fs` from the core package. `wallet.ts` generates and returns credentials; persistence is the caller's job. The existing `saveWallet`/`loadWallet` move to the CLI scripts that use them.
- **No viem re-export**: Import viem internally but don't expose it. Users pass a private key string; the package creates accounts internally.
- **Environment-agnostic**: Works in Node 18+, Cloudflare Workers, Deno, and browsers. Use `crypto.subtle` for hashing (already done in signed-fetch.ts).
- **Tree-shakeable**: Each module is independently importable.

**Core API (~150 lines total)**:
```ts
// Generate a fresh agent wallet
const wallet = await generateWallet();
// { privateKey, eoa, smartAccount, chain, relay, ... }

// Create authenticated fetch for the relay
const signedFetch = createSignedFetch(wallet);

// Send SBC to someone
const result = await sendSbc(wallet, { to: "0x...", amount: "0.50" });
// { txHash, confirmed: true }

// Batch send to multiple recipients
const results = await sendBatch(wallet, [
  { to: "0x...", amount: "0.003" },
  { to: "0x...", amount: "0.003" },
]);

// Sweep EOA balance to SA (EIP-3009)
const sweep = await sweepEoaToSa(wallet);
// { txHash, amount: "$0.42" }

// Wait for receipt with 200ms polling
const receipt = await waitForReceipt(signedFetch, opHash);
```

**Migration**: The existing `agent/` scripts become thin CLI wrappers that import from `@superdupersimple/agent`. The `agent/agent.test.ts` tests move to `packages/agent/src/__tests__/`.

**Files**: New `packages/agent/` directory. Refactor `agent/send.ts`, `agent/swarm-batch.ts`, `agent/lib/signed-fetch.ts`, `agent/lib/agent-wallet.ts`.
**Complexity**: Medium — mostly reorganization, not new logic. ~200 lines of package code, ~150 lines of test updates.
**Tests**: Migrate existing 18 tests + add 6 new: `sendBatch`, `sweepEoaToSa`, `waitForReceipt`, `generateWallet` (no fs), `createSignedFetch` headers, constants export.

---

## Issue #4 — `fund_agents` MCP tool (batch fund from caller's SA)

**Problem**: The existing `POST /fund/batch` uses the lighthouse faucet pool — each address gets a $0.01 drip, rate-limited to 3/IP/day. For swarms, the parent should fund children from its own SA balance, not the faucet.

**Solution**: Two new endpoints + one MCP tool.

### Lighthouse: `POST /fund/batch/self`

```
POST /fund/batch/self
{
  "from": "0x<parent_eoa>",
  "recipients": [
    { "address": "0x<child1_eoa>", "amount": "0.003" },
    { "address": "0x<child2_eoa>", "amount": "0.003" }
  ]
}
```

**Logic**:
1. Validate `from` and all recipient addresses.
2. Derive parent's SA. Check its SBC balance ≥ sum of all amounts.
3. Check the parent has a grant or escrow (authorization to spend).
4. Build a single `executeBatch` UserOp:
   - Each call is `SBC.transfer(childSA, amount)` where `childSA` is derived from the child's EOA.
5. Return `{ ok: true, userOpHash, sessionId }` — parent signs the UserOp hash.
6. Parent calls `POST /fund/batch/self/execute` with `{ sessionId, signature }`.
7. Auto-register each child in KV (`funded:{eoa}`).

**Why not reuse `/send/prepare`?** Because prepare handles one recipient. Building a single batched UserOp is significantly cheaper (1 tx vs N txs) and faster (3.5s vs N×7s).

### MCP: `fund_agents` tool

```ts
// In workers/mcp/src/tools/send.ts
{
  name: "fund_agents",
  description: "Fund multiple agent wallets from your balance in one transaction",
  inputSchema: {
    recipients: [{ address: "0x...", amount: "0.003" }]
  }
}
```

Uses `props.eoa` as the `from` (identity enforcement, same as other MCP tools).

**Files**: `workers/lighthouse/src/index.ts` (new endpoints), `workers/mcp/src/tools/send.ts` (new tool).
**Complexity**: Medium — the batch UserOp builder exists in `swarm-batch.ts`, needs porting to the lighthouse. ~120 lines.
**Tests**: 5 — valid batch, insufficient balance, empty recipients, exceeds grant, execute with valid sig.

---

## Issue #5 — Fix `/consolidate/execute` paymaster error

**Problem**: `paymaster_error: not a valid hex address at [0].sender`

**Root cause**: Line 1308 in `index.ts`:
```ts
sender: toHex(userOp.sender),  // ❌ BUG
```

`userOp.sender` is already a hex address string like `"0x63f7A6D3..."`. Viem's `toHex()` on a string converts it to hex-encoded UTF-8: `"0x3078363366..."` (the ASCII bytes of the address characters). The paymaster then correctly rejects it as an invalid address.

**Evidence**: The other two `pm_getPaymasterData` calls in the same file use `sender: userOp.sender` without `toHex()`:
- Line 864 (`/send/prepare`): `sender: userOp.sender` ✅
- Line 1588 (`/consolidate/submit` path): `sender: userOp.sender` ✅
- Line 1308 (`/consolidate/execute`): `sender: toHex(userOp.sender)` ❌

**Fix**: One line change:
```ts
// Line 1308: change
sender: toHex(userOp.sender),
// to
sender: userOp.sender,
```

**Also fix**: The polling interval in `/consolidate/submit` (line 1440) uses `setTimeout(r, 1000)` instead of 200ms. Update to match the 200ms standard from v0.9.0.

**Files**: `workers/lighthouse/src/index.ts`
**Complexity**: Trivial — 2 line changes (sender fix + polling interval).
**Tests**: 2 — consolidate/execute returns UserOp hash (not paymaster error), consolidate/submit polls at 200ms.

---

## Issue #6 — Document relay auth scheme in `/skill` and `/openapi.json`

**Problem**: The relay auth scheme is well-implemented (see `workers/relay/src/index.ts` lines 100–197) but not documented in the agent-facing surfaces. Agents discover it only by reading source code or the swarm field report.

**What needs documenting**:

### A. Relay auth scheme
- **Three headers**: `X-Simple-Address`, `X-Simple-Timestamp`, `X-Simple-Signature`
- **Message format**: `simple:{timestamp}:{pathname}:{bodyHash}` where bodyHash is `SHA-256(body)` hex or `"empty"`
- **Signature**: EIP-191 `personal_sign` over the message, signed by the agent's EOA private key
- **Timestamp window**: ±5 minutes (300,000ms, defined in relay `SIGNATURE_WINDOW_MS`)
- **Address**: The agent's SimpleAccount address (not EOA) in `X-Simple-Address`

### B. Allowed contract calls
The relay enforces a calldata allowlist (relay `index.ts` lines 155–196):

**ERC-20 on SBC** (`0x33ad...14Fb` on Radius):
- `transfer(address,uint256)` — selector `a9059cbb`
- `transferFrom(address,address,uint256)` — selector `23b872dd`
- `approve(address,uint256)` — selector `095ea7b3`
- `transferWithAuthorization(...)` — selector `e3ee160e` (EIP-3009)
- `permit(...)` — selector `d505accf`

**Escrow operations** (cross-chain settlement):
- `open(...)` — selector `d0955fe2`
- `openFor(...)` — selector `7253868b`

**Batch format**: `SimpleAccount.executeBatch(address[],uint256[],bytes[])` — each `dest` must be an allowed token, each `func` must be an allowed selector.

### C. Relay URL
`https://relay.superdupersimple.com/rpc/radius`

### D. Rate limits
- 60 requests per address per minute (relay-side)
- 10 UserOps per address per day (lighthouse relay rate limit)

### Implementation

**AGENT_SKILL** (in the lighthouse `index.ts` AGENT_SKILL string): Add a new section:

```markdown
## Direct relay access (advanced)

For agents that build their own UserOps instead of using /send/prepare:

### Authentication
Every request to the relay must include three headers:
...
```

**OpenAPI spec**: Add the relay as a second `servers` entry and document the RPC methods:
```json
{
  "servers": [
    { "url": "https://api.superdupersimple.com" },
    { "url": "https://relay.superdupersimple.com", "description": "Relay (bundler + paymaster)" }
  ]
}
```

Add paths for:
- `POST /rpc/radius` with the JSON-RPC methods as described operations
- Security scheme for the 3-header auth

**Files**: `workers/lighthouse/src/index.ts` (AGENT_SKILL string + OpenAPI object)
**Complexity**: Small — documentation only, no logic changes. ~80 lines added to AGENT_SKILL, ~40 lines to OpenAPI.
**Tests**: 1 — verify `/skill` output contains "X-Simple-Signature" and `/openapi.json` contains the relay server.

---

## Implementation Order

| Priority | Issue | Why first | Effort |
|----------|-------|-----------|--------|
| 1 | **#5 — Fix consolidate** | One-line bug fix, unblocks sweeps | 10 min |
| 2 | **#6 — Document relay auth** | Docs only, unblocks agent developers | 30 min |
| 3 | **#1/#2 — Register-without-drip** | Small feature, unblocks parent-funded swarms | 45 min |
| 4 | **#4 — fund_agents MCP tool** | Medium feature, depends on #1 (auto-registers children) | 1.5 hr |
| 5 | **#3 — @superdupersimple/agent package** | Reorganization, benefits from #1–#6 being done first | 2 hr |

**Total estimated**: ~5 hours for all 5 issues.

Issues #5 and #6 can be done in parallel. Issue #4 depends on #1 (register-without-drip for the children). Issue #3 should go last since it benefits from all the other APIs being stable.

---

## Dependencies between issues

```
#5 (consolidate fix) ──────────────────────┐
                                            ├──→ #3 (@superdupersimple/agent package)
#6 (relay docs) ───────────────────────────┤
                                            │
#1/#2 (register-without-drip) ──→ #4 (fund_agents) ──┘
```
