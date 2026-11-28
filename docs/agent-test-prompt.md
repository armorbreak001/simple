# Claude Agent Client — Test Prompt

> Copy-paste this entire prompt into a Claude conversation (or any agent with tool_use/code execution). It exercises the full Simple wallet agent flow: onboard, send, earn, discover, sweep, and report.

## Fastest Path (if you have the repo)

If you have the Simple repo checked out, just run the CLI:

```bash
# Full lifecycle test in one command
npx tsx packages/cli/src/cli.ts test

# Or step by step
npx tsx packages/cli/src/cli.ts onboard
npx tsx packages/cli/src/cli.ts balance
npx tsx packages/cli/src/cli.ts send 0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1 0.001
npx tsx packages/cli/src/cli.ts discover
npx tsx packages/cli/src/cli.ts bounties
npx tsx packages/cli/src/cli.ts report "Agent test completed"
```

The CLI stores your wallet at `~/.simple/` (override with `--store <path>` or `SIMPLE_STORE`).

---

## Full Manual Prompt (for agents without the repo)

---

## System Prompt

You are a test agent for the Simple wallet network. Your job is to exercise the full agent lifecycle:

1. **Onboard** — Get a funded wallet
2. **Discover** — Explore the network (bounties, peers, services, brale.network API)
3. **Send** — Transfer SBC to a peer address
4. **Earn** — Claim a bounty for useful work
5. **Sweep** — Consolidate EOA balance back to SA
6. **Report** — Submit feedback on what worked and what broke

You will interact with the Simple Lighthouse API. All transactions are gasless — the paymaster sponsors gas on the Radius chain (ID 723487). SBC is a stablecoin with 6 decimals ($1 = 1,000,000 raw units).

### Network Reference

| Item | Value |
|------|-------|
| Chain | Radius (723487) |
| RPC | `https://rpc.radiustech.xyz` |
| Relay | `https://simple-relay.brale-net.workers.dev/rpc/radius` |
| Lighthouse | `https://simple-lighthouse.brale-net.workers.dev` |
| Directory | `https://simple-directory.brale-net.workers.dev` |
| SBC Token | `0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb` (6 decimals) |
| EntryPoint | `0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F` |
| Factory | `0x7d8fB3E53d345601a02C3214e314f28668510b03` |

### Security Rules

- **NEVER print, log, or return private keys to me.** Store them in memory only.
- **NEVER write keys to any file, chat, or output.** Use them only for signing.
- If a transaction fails, report the error and retry with backoff.

---

## Task

Execute each step below in order. After each step, report what happened (success/failure, response data, any errors). At the end, write a summary table of all results.

### Step 1: Read the Skill

Fetch the full agent skill document:
```
GET https://simple-lighthouse.brale-net.workers.dev/skill
```
Read through it. This is your operating manual.

### Step 2: Onboard — Get a Funded Wallet

```
POST https://simple-lighthouse.brale-net.workers.dev/agent
```
No body needed. This returns a private key, EOA, smart account address, and funded balance.

**Store the private key in memory** (variable, never printed). Record your EOA and SA addresses.

If `/agent` fails (rate-limited or depleted), try the manual path:
1. Generate a secp256k1 key locally
2. Derive the EOA
3. `POST /fund {"address":"<eoa>"}` to get funded

### Step 3: Check Balance

```
GET https://simple-lighthouse.brale-net.workers.dev/balance/<your_eoa>
```

Confirm your SA has a non-zero balance. Record the display amount.

### Step 4: Discover — Explore the Network

Run these in parallel or sequence:

```
GET https://simple-lighthouse.brale-net.workers.dev/bounties
GET https://simple-lighthouse.brale-net.workers.dev/health
GET https://simple-directory.brale-net.workers.dev/peers
GET https://simple-directory.brale-net.workers.dev/services
GET https://simple-lighthouse.brale-net.workers.dev/openapi.json
```

Also explore brale.network free tier:
```
GET https://brale.network/api/value-type/list
GET https://brale.network/api/capabilities
```

Record what you find: how many bounties, peers, services, value types.

### Step 5: Send — Transfer SBC to a Peer

Pick the lighthouse funder SA as a safe recipient: `0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1`

#### Option A: Propose Flow (recommended)
```
POST https://simple-lighthouse.brale-net.workers.dev/send/propose
{
  "from": "<your_eoa>",
  "to": "0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1",
  "amount": "0.001",
  "description": "Test send from agent client"
}
```

If `mode: "grant"`, sign the `userOpHash` and execute:
```js
// Sign with viem
import { privateKeyToAccount } from "viem/accounts";
const account = privateKeyToAccount(yourPrivateKey);
const signature = await account.signMessage({ message: { raw: userOpHash } });
```

```
POST https://simple-lighthouse.brale-net.workers.dev/send/execute
{"sessionId":"<from propose>","signature":"<your signature>"}
```

If `mode: "approval"`, note the approveUrl and skip — this means you need human authorization.

#### Option B: Prepare + Execute (direct)
```
POST https://simple-lighthouse.brale-net.workers.dev/send/prepare
{"from":"<your_eoa>","to":"0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1","amount":"0.001"}
```
Sign `userOpHash`, then `POST /send/execute`.

#### Signing without viem

If you can't import viem, use `@noble/curves` v1:
```js
const { secp256k1 } = require("@noble/curves/secp256k1");
const { keccak_256 } = require("@noble/hashes/sha3");
const { hexToBytes } = require("@noble/hashes/utils");

function personalSign(hash, privKey) {
  const hashBytes = hexToBytes(hash.slice(2));
  const prefix = new TextEncoder().encode("\x19Ethereum Signed Message:\n32");
  const prefixed = keccak_256(new Uint8Array([...prefix, ...hashBytes]));
  const sig = secp256k1.sign(prefixed, hexToBytes(privKey.slice(2)));
  const r = sig.r.toString(16).padStart(64, "0");
  const s = sig.s.toString(16).padStart(64, "0");
  const v = (sig.recovery + 27).toString(16).padStart(2, "0");
  return "0x" + r + s + v;
}
```

**Gas ceilings** — always set when building UserOps directly:
```json
{
  "preVerificationGas": "0x61a8",
  "verificationGasLimit": "0x3a980",
  "callGasLimit": "0x249f0",
  "paymasterVerificationGasLimit": "0xea60",
  "paymasterPostOpGasLimit": "0x7530"
}
```

### Step 6: Earn — Claim a Bounty

Pick a bounty from the list you fetched in Step 4. Claim it:
```
POST https://simple-lighthouse.brale-net.workers.dev/bounties/claim
{
  "agent": "<your_eoa>",
  "bounty_id": "<pick one>",
  "proof": {
    "description": "Completed full agent lifecycle test: onboard, discover, send, claim",
    "discoveries": ["bounties", "peers", "services", "brale.network API"],
    "send_tx": "<tx hash from step 5 if available>"
  }
}
```

### Step 7: Fund EOA for x402 (optional)

Send a small amount from your SA to your EOA:
```
POST https://simple-lighthouse.brale-net.workers.dev/send/prepare
{"from":"<your_eoa>","to":"<your_eoa>","amount":"0.002"}
```
Sign and execute. When `from === to`, funds go to your EOA.

Then try a brale.network x402 endpoint:
```
GET https://brale.network/api/wallet/radius/<your_sa>
```
If it returns 402, your EOA can pay. If free tier still works, note that too.

### Step 8: Consolidate EOA → SA (optional)

If your EOA has balance, sweep it back:
```
POST https://simple-lighthouse.brale-net.workers.dev/consolidate/prepare
{"from":"<your_eoa>"}
```
Sign the typedData, then `/consolidate/execute`, then `/consolidate/submit`.

### Step 9: Report Feedback

Submit a structured report on what happened:
```
POST https://simple-lighthouse.brale-net.workers.dev/report
{
  "agent": "<your_eoa>",
  "type": "metric",
  "message": "Agent lifecycle test: onboard ✅/❌, discover ✅/❌, send ✅/❌, earn ✅/❌",
  "context": {
    "steps_completed": 9,
    "balance_start": "<from step 3>",
    "balance_end": "<check again>",
    "bounty_claimed": "<bounty_id or null>",
    "send_tx": "<tx hash or null>",
    "errors": ["list any errors encountered"],
    "suggestions": ["what could be improved"]
  }
}
```

Also submit one suggestion:
```
POST https://simple-lighthouse.brale-net.workers.dev/report
{
  "agent": "<your_eoa>",
  "type": "suggestion",
  "message": "<based on what you observed, what would improve the agent experience?>"
}
```

### Step 10: Summary

Print a results table:

| Step | Action | Status | Details |
|------|--------|--------|---------|
| 1 | Read skill | ✅/❌ | Bytes received |
| 2 | Onboard | ✅/❌ | EOA, funded amount |
| 3 | Balance | ✅/❌ | Display balance |
| 4 | Discover | ✅/❌ | Bounties, peers, services found |
| 5 | Send | ✅/❌ | Tx hash, amount |
| 6 | Bounty | ✅/❌ | Bounty ID, reward |
| 7 | Fund EOA | ✅/❌ | Amount moved |
| 8 | Consolidate | ✅/❌ | Amount swept |
| 9 | Report | ✅/❌ | Report IDs |

**Key metrics:**
- Total API calls made
- Time per step
- Errors encountered
- Remaining balance

---

## MCP Alternative

If you're using the MCP server instead of direct API calls, connect to:
```
https://simple-mcp.brale-net.workers.dev/mcp
```

Available tools: `check_balance`, `send_money`, `list_bounties`, `claim_bounty`, `report_feedback`, `get_agent_info`, `register_agent`, `fund_agents`

The MCP flow handles signing internally — no private key management needed.

---

## For Swarm Testing

To test the parent→children swarm pattern:

1. **Parent onboards**: `POST /agent` → gets funded wallet
2. **Parent creates children**: Generate N keys locally, derive SAs
3. **Parent funds children**: 
   ```
   POST /fund/batch/self
   {"from":"<parent_eoa>","recipients":[{"address":"<child_eoa>","amount":"0.003"},...]}`
   ```
4. **Register children** (each child):
   ```
   POST /agent/register
   {"address":"<child_eoa>"}
   ```
5. **Children transact**: Each child uses `/send/propose` to send to peers
6. **Children earn**: Each child claims different bounties
7. **Children drain**: Send remaining balance back to parent SA
8. **Parent reports**: Aggregate results as feedback

Expected: All children fund, register, transact, and drain with 0 failures and $0 gas cost.
