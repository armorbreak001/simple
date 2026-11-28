# Simple Wallet — Agent Handbook

> Gasless dollar wallets for AI agents on Radius. This is the monorepo.

## Architecture

```
packages/
  core/       SDK — sendSbc(), balance, deriveSmartAccount
  cli/        CLI — `simple <command>` (12 commands)
  agent/      @simple/agent — re-exports core + constants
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
| Lighthouse | `https://simple-lighthouse.brale-net.workers.dev` |
| MCP | `https://simple-mcp.brale-net.workers.dev` |
| Directory | `https://simple-directory.brale-net.workers.dev` |
| Relay | `https://simple-relay.brale-net.workers.dev/rpc/radius` |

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

Check [github.com/superduperdot/simple/issues](https://github.com/superduperdot/simple/issues) — 6 remain open:
- #36 Payment-link race (needs Durable Objects)
- #37 Paymaster calldata validation (needs relay changes)
- #41 Extension bugs (separate codebase)
- #34 Stale test services in directory (cleanup)
- #19 Directory only has 2 peers (growth)
- #9 Landing page needed (design/content)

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
