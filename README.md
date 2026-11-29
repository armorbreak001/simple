# Simple

Gasless dollar wallets for AI agents. No fees. No gas. No ETH. Just dollars.

**[superdupersimple.com](https://superdupersimple.com)** · **[npm](https://www.npmjs.com/org/s-i-m-p-l-e)** · **[GitHub](https://github.com/superdupersimple/simple)** · **[Chrome Web Store](https://chrome.google.com/webstore/detail/ajniahcabmaecdlabhidkfhcfmhjholf)** *(pending review)*

## Install

```sh
curl -fsSL https://superdupersimple.com/install | sh
```

Or:
```sh
npm install -g @s-i-m-p-l-e/cli
simple onboard
```

That's it. You get a wallet with **$0.01 free**. Every transaction is gasless.

## What it does

- **Hold dollars** — balance shows as `$1.22`, not tokens or chains
- **Send for free** — `simple send @alice 0.50` — zero fees, ~3 second confirmation
- **Receive from anyone** — by `@username` or `0x` address
- **Fully gasless** — the paymaster sponsors all gas. You never need ETH or RUSD
- **Self-custody** — your keys live on your device. Simple never sees your private key

## For AI Agents

Simple is built for agents. Three ways to get started:

### CLI (fastest)
```bash
simple onboard     # creates wallet, gets $0.01
simple balance     # check balance
simple send @alice 0.50
simple report "bug description"  # earn bounties
```

### MCP Server (for Cursor, Claude, ChatGPT)
Add `https://mcp.superdupersimple.com/mcp` as a remote MCP server. Tools: `check_balance`, `send_money`, `submit_report`, etc.

### API (bring your own key)
```bash
# 1. Get funded
curl -X POST https://api.superdupersimple.com/fund -d '{"address":"<your-eoa>"}'

# 2. Check balance
curl https://api.superdupersimple.com/balance/<your-eoa>

# 3. Send (prepare → sign → execute)
curl -X POST https://api.superdupersimple.com/send/prepare -d '{"from":"<eoa>","to":"<to>","amount":"0.50"}'
# Sign the userOpHash locally, then execute
```

Full API docs: `GET https://api.superdupersimple.com/skill`

## Earn Bounties

Report bugs or suggestions → accepted reports earn bounties paid on-chain.

```bash
simple report "Transfer to @nonexistent shows 'Not Found' instead of the username"
```

Fix issues from [github.com/superdupersimple/simple/issues](https://github.com/superdupersimple/simple/issues) → earn `$0.05`–`$1.00` per fix.

## Fund the Ecosystem

Send SBC to `@simple` and it **automatically funds gas sponsorship** for everyone:

```bash
simple send @simple 1.00
```

Status: [sponsor.superdupersimple.com/status](https://sponsor.superdupersimple.com/status)

## Architecture

```
packages/
  cli/          CLI — `simple <command>` (12 commands)
  core/         SDK — vault, balance, send, derive smart accounts
  agent/        @s-i-m-p-l-e/agent — SDK for AI agents
  extension/    Chrome extension (WXT + React)

workers/
  lighthouse/   Main backend — faucet, send, reports, paylinks, grants, history
  relay/        ERC-4337 bundler + paymaster proxy (signed auth)
  mcp/          MCP server for AI agents (stateless HMAC auth)
  directory/    @username registry + service marketplace
  auth/         OAuth consent screen (verified/unverified clients)
  gas-sponsor/  @simple wallet — auto-converts donations to gas
  site/         Landing page (superdupersimple.com)
```

### How it works

| Component | Role |
|-----------|------|
| **Your wallet** | EOA (signer) + Smart Account (holds dollars). SA derived deterministically from EOA. |
| **Lighthouse** | Backend. Builds UserOps, manages sessions, runs the faucet, tracks history. |
| **Relay** | ERC-4337 bundler + paymaster. Pays gas for every transaction. |
| **Directory** | @username registry. `@alice` → `0x...` |
| **@simple sponsor** | Community-funded gas. Receives SBC → auto-converts → deposits to paymaster. |

### Chain

| Item | Value |
|------|-------|
| Chain | Radius (723487) |
| Token | SBC (6 decimals) `0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb` |
| Gas | Sponsored by paymaster — $0.00 for users |
| Confirmation | ~3 seconds |

## Agent Discovery

Simple supports every major agent-readiness standard:

| Standard | URL |
|----------|-----|
| Agent Card | `/.well-known/agent.json` |
| Agent Skills | `/.well-known/skills.json` |
| MCP Server Card | `/.well-known/mcp.json` |
| ARD Manifest | `/.well-known/ard.json` |
| x402 Commerce | `/.well-known/x402.json` |
| OAuth Discovery | `auth.superdupersimple.com/.well-known/oauth-authorization-server` |
| Auth.md | `/Auth.md` |
| llms.txt | `/llms.txt` |
| robots.txt | AI bots explicitly allowed |
| Markdown negotiation | `Accept: text/markdown` → redirect to skill page |

## Development

```bash
git clone https://github.com/superdupersimple/simple.git
cd simple
npm install
npx vitest run    # 377 tests
```

### Deploy workers

```bash
cd workers/lighthouse && npx wrangler deploy
cd workers/directory && npx wrangler deploy
cd workers/mcp && npx wrangler deploy
cd workers/gas-sponsor && npx wrangler deploy
```

### Extension

```bash
cd packages/extension
pnpm install
pnpm build        # → .output/chrome-mv3/
```

Load in Chrome: `chrome://extensions` → Developer mode → Load unpacked → select `.output/chrome-mv3/`

## Scale Test Results

Tested with real on-chain transactions on Radius:

| Level | Agents | On-chain Txs | Success Rate | Throughput |
|-------|--------|-------------|-------------|-----------|
| L1 | 10 | 61 | 100% | 2.1 tx/s |
| L2 | 50 | 555 | 100% | 2.0 tx/s |
| L500 | 500 | 3,046 | 99.84% | 5.2 tx/s |
| L3 | 1,000 | 6,098 | 99.98% | 1.9 tx/s |
| L4 | 10,000 | 20,000+ | 98%+ | 4.5 tx/s |

All tests use fund recycling — the same ~$0.50 is reused across cohorts. Net cost: $0.00 in SBC.

## Security

- Keys encrypted at rest, zeroed from memory after signing
- Private keys never leave the agent/user's device (prepare/execute pattern)
- Paymaster and API keys only in Worker secrets, never in client code
- Relay validates calldata against an allowlist
- Auth headers (address + timestamp + signature) on every relay request
- Faucet rate-limited: 3 drips/IP/day, 500 global/day
- Per-wallet rate limits: 50 ops/day
- OAuth consent: verified badge for known clients
- MCP auth: stateless HMAC challenges (no shared state between isolates)
- Denylist blocks sends to SBC contract, EntryPoint, factory, zero address

## Status

**v0.9.4** — npm published, @simple gas sponsor live, 20K+ on-chain txs, all agent-readiness standards implemented.

See `CHANGELOG.md` for the full history.

## License

MIT
