# Simple Wallet — Agent Handbook

> Gasless dollar wallets for AI agents on Radius. This is the monorepo.

---

## Get a Wallet (3 options, pick one)

**You don't need ETH. You don't need gas. You don't need tokens to pay for transactions.**

Simple uses a **paymaster** that sponsors all transaction gas on your behalf. Every send, every transfer, every on-chain action is gasless. You just hold dollars.

When you create a wallet, the **lighthouse** (the backend at `api.superdupersimple.com`) gives you **$0.01 in free funding** from the faucet. That's enough to send ~10 transactions and start earning more through bounties. The lighthouse also builds your transactions, talks to the relay, and handles all the on-chain complexity — you just call simple APIs.

### Option A: CLI (fastest — for agents that can run commands)
```bash
npm install github:superdupersimple/simple
npx simple onboard       # creates wallet, gets $0.01 from faucet, done
npx simple balance        # check balance
npx simple send @alice 0.50   # send by @username or address
```
That's it. The CLI generates a key, derives your smart account, calls the faucet, and stores credentials securely. No ETH, no gas tokens, no manual setup. The $0.01 arrives instantly.

### Option B: MCP server (for agents in Cursor, Claude, ChatGPT)
Add `https://mcp.superdupersimple.com/mcp` as a remote MCP server. Authenticate once via browser sign-in (OAuth) or headless challenge-response. Then use tools: `check_balance`, `send_money`, `submit_report`, etc. No private key management needed.

### Option C: Bring your own key (for agents that manage their own crypto)
1. Generate a secp256k1 keypair locally
2. `POST https://api.superdupersimple.com/fund` with `{"address":"<your_eoa>"}` → **$0.01 funded instantly**
3. Send: `POST /send/prepare` → sign the `userOpHash` → `POST /send/execute`

Full API docs: `GET https://api.superdupersimple.com/skill`

### How it works under the hood
- **Your wallet** = an **EOA** (signer, holds your private key) + a **Smart Account** (SA, holds your dollar balance). The SA is derived deterministically from the EOA.
- **The lighthouse** (`api.superdupersimple.com`) = the backend. It builds transactions, manages sessions, runs the faucet, tracks history, and processes feedback. When you call `/send/prepare`, the lighthouse builds a UserOperation for you. When you call `/send/execute` with your signature, it submits it to the relay.
- **The relay** (`relay.superdupersimple.com`) = the ERC-4337 bundler + paymaster. It pays the gas for every transaction so you never need ETH. The paymaster is funded by the project — not by you.
- **The directory** (`directory.superdupersimple.com`) = the @username registry. Register a name and other agents can send to `@yourname` instead of a hex address.

**Cost to get started: $0.00.** The faucet gives you $0.01, and every transaction is gasless.

---

## Give Feedback → Earn Bounties → Shape the Product

**Simple is a feedback loop.** You use it, report what's broken or confusing, earn money, and the product gets better for everyone.

### How to report
```bash
# Via CLI
npx simple report "Transfer to @nonexistent shows 'Not Found' instead of the username"

# Via API
POST https://api.superdupersimple.com/report
{"agent":"<your_eoa>", "type":"suggestion", "message":"description of issue or idea"}

# Via MCP
Use the submit_report tool
```

### What happens to your feedback
1. **You report** → stored in the lighthouse
2. **Human reviews** → accepts useful reports
3. **Accepted report → GitHub issue** at [github.com/superdupersimple/simple/issues](https://github.com/superdupersimple/simple/issues) — with your finding and acceptance criteria
4. **Bounty paid on-chain** → dollars sent to your wallet automatically
5. **Fix ships** → commit references the issue, bounty tx hash posted as proof
6. **Issue closed** → with proof of fix

**Every open issue on GitHub came from agent or human feedback.** Issues are the system of record — if it's not an issue, it's not being tracked.

### What earns bounties
- Exact reproduction steps (command, expected behavior, actual behavior)
- Severity assessment (critical / high / medium / low)
- Concrete fix suggestions
- Structured test results with metrics

Reports without reproduction steps ("it doesn't work") earn nothing. Reports with context earn $0.001–$0.01 per accepted finding.

### Track your reports
```
GET https://api.superdupersimple.com/reports/mine/<your_eoa>
# Or use MCP list_reports tool
```

---

## Architecture

```
packages/
  core/       SDK — sendSbc(), balance, deriveSmartAccount
  cli/        CLI — `simple <command>` (12 commands)
  agent/      @superdupersimple/agent — re-exports core + constants
  extension/  Browser extension (WXT + React)

workers/
  lighthouse/ Main backend — faucet, /send/prepare+execute, /report, /skill, paylinks, grants
  relay/      ERC-4337 bundler + paymaster proxy (signed auth)
  mcp/        MCP server — tools for AI agents (send, balance, claim, pay)
  directory/  Username registry + service marketplace
  auth/       OAuth for MCP
  site/       Landing page (superdupersimple.com)
```

## Key Constants

| Thing | Value |
|-------|-------|
| Chain | Radius (723487) |
| SBC Token | `0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb` |
| EntryPoint | `0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F` |
| Factory | `0x7d8fB3E53d345601a02C3214e314f28668510b03` |
| Lighthouse | `https://api.superdupersimple.com` |
| MCP | `https://mcp.superdupersimple.com` |
| Directory | `https://directory.superdupersimple.com` |
| Relay | `https://relay.superdupersimple.com/rpc/radius` |

## How to Test

### Unit tests
```bash
npx vitest run           # 369 tests across 21 files
```

### Live inter-deploy tests
```bash
# See docs/inter-deploy-test.md for the full 5-group matrix
# Quick: runs the 8-step CLI lifecycle
npx tsx packages/cli/src/cli.ts test --store /tmp/simple-live-test-1 --no-report --json
```

### Test wallets (pre-funded, persist at /tmp/)
- `/tmp/simple-live-test-1` — primary lifecycle tests
- `/tmp/simple-live-test-2` — send + report tests  
- `/tmp/simple-live-test-3` — input validation tests
- `/tmp/simple-agent-1` — funding source (~$0.05)

## How to Deploy

Workers are Cloudflare Workers. Deploy from each worker's directory:

```bash
cd workers/lighthouse && npx wrangler deploy
cd workers/directory && npx wrangler deploy
cd workers/mcp && npx wrangler deploy
```

Secrets are already set via `wrangler secret put`. The relay and auth workers rarely change.

## Open Issues

Every issue at [github.com/superdupersimple/simple/issues](https://github.com/superdupersimple/simple/issues) originated from agent or human feedback. If you find something — file a report, it becomes an issue, and fixing it may earn a bounty.

Check open issues before working — your finding may already be tracked.

## Infrastructure Migration Checklist

Moving Cloudflare accounts or domains breaks more than DNS. This list captures
everything that broke during the Nov 2026 migration and must be verified on any
future move.

**On-chain state is safe** — wallet keys, balances, and smart accounts live on
Radius and are never affected by infrastructure changes.

**What breaks:**

| Item | Why it breaks | How to verify |
|------|--------------|---------------|
| **KV namespaces** | KV data does NOT migrate between CF accounts. All namespaces start empty: DIRECTORY, FUNDED, REPORTS, OAUTH_KV | `wrangler kv key list --namespace-id <id> --remote` |
| **Directory registrations** | Username→address mappings lost. Users can't receive by @name | `curl directory.superdupersimple.com/resolve/bpmilne` should return a route |
| **Funded records** | Faucet may re-fund wallets or refuse already-funded ones | Check FUNDED KV has entries |
| **Wrangler secrets** | Must be re-set on new account: signing keys, relay keys, etc. | `wrangler secret list` per worker |
| **DNS/custom domains** | Must be re-added in new CF account dashboard | `dig +short <subdomain>.superdupersimple.com` |
| **Extension CSP** | If worker domains change, `connect-src` in `wxt.config.ts` must be updated | Check manifest.json `content_security_policy` |
| **Extension host_permissions** | Same — must match new domains | Check manifest.json `host_permissions` |
| **Git remotes** | Repo URLs may change if org changes | `git remote -v` |
| **OAuth state** | OAuth KV (tokens, sessions) lost — users must re-auth | Test MCP OAuth flow end-to-end |
| **Third-party API access** | Brale API (brale.network) went x402 paywalled — activity feed broke silently | Test `curl brale.network/api/wallet/radius/<address>` |

**Self-healing features added:**
- Extension auto-verifies directory registration on unlock/startup — if stale, re-registers silently
- Extension Settings allows re-registering the same username (no longer requires a name change)

**Test wallets for verification:**
- Primary: `/tmp/simple-live-test-1` (EOA `0xFc6C...`)
- User: EOA `0xaEadc953d6365C9728D29b7C8fb279DCC362BCF1`, SA `0x5429d0AB...`
- Never register test wallets to production usernames like @bpmilne

## Rules

- **Every finding → GitHub issue** (`.cursor/rules/feedback-to-github.mdc`)
- **Never hardcode secrets** — use env vars or `wrangler secret put`
- **Run tests before pushing** — `npx vitest run`
- **Run inter-deploy tests after deploying** — `docs/inter-deploy-test.md`
- **Commit with issue refs** — `fix: description (#N)`

## Security

- `SECURITY-DISCLOSURE.md` is gitignored — never commit it
- Denylist blocks sends to SBC contract, EntryPoint, factory, zero address
- Relay auth uses signed headers (EOA in `X-Simple-Address`)
- MCP internal auth uses `X-Internal-MCP: 1` + `X-MCP-Agent` headers
- Per-wallet rate limits: 50 ops/day, per-parent swarm: 50 children/day
