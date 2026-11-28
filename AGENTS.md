# Simple Wallet — Agent Handbook

> Gasless dollar wallets for AI agents on Radius. This is the monorepo.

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

## Wallet Model

Every agent has an **EOA** (signer, holds the private key) and a **Smart Account** (SA, holds the balance). The SA is derived deterministically from the EOA via the factory contract. The relay uses the **paymaster** to sponsor all gas — agents never need ETH.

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

Check [github.com/superdupersimple/simple/issues](https://github.com/superdupersimple/simple/issues) for current issues.
- #1 Surface review remaining items (OpenAPI schemas, brand identity, consent limits)
- #2 Activity feed empty — Brale API now returns x402 paywall
- #3 Directory registration lost during Cloudflare account migration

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
