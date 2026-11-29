# Simple

A dollar wallet that just works. No fees. No gas. No jargon.

Simple is a Chrome/Brave browser extension that lets normal people hold, send, and receive dollars. Under the hood it's SBC on Radius, but users never see that. They see a dollar balance, a send button, and a receive QR code.

## What it does

- **Hold dollars** — your balance shows as `$1.22`, not tokens or chains
- **Send for free** — type an amount, paste an address, done. Fee: $0.00
- **Receive from anywhere** — Base or the Dollar Network. Send USDC, SBC, cfUSD, or USDGLO and it auto-converts to your dollar balance
- **Fully gasless** — the EOA never needs ETH or rUSD. Every transaction uses sponsored UserOps through the relay paymaster
- **Self-custody** — your keys live on your device, encrypted with Touch ID or a password. Simple never has access to your money

## Install & Test

### Option A: Chrome Web Store (Unlisted)
Ask a team member for the direct CWS link. One click to install, auto-updates included.

### Option B: From source
```bash
git clone https://github.com/superdupersimple/simple.git
cd simple
pnpm install
pnpm build
```

Then load in Chrome:
1. Open `chrome://extensions`
2. Enable **Developer mode** (toggle, top right)
3. Click **Load unpacked**
4. Select the `packages/extension/.output/chrome-mv3/` folder
5. Pin Simple from the extensions menu (puzzle piece icon in the toolbar)

### First run
1. Click the **$** icon in your toolbar
2. Choose **Create Wallet**
3. Set a password (12+ characters)
4. **Save your recovery phrase** — write it down or copy it. You won't see it again.
5. Confirm one of the words to verify you saved it
6. You're in. Your balance starts at $0.00.

### Test the dApp provider
1. Go to [app.uniswap.org](https://app.uniswap.org)
2. Click **Connect** → you should see **Simple** in the wallet list
3. Click **Simple** → the popup opens (unlock first if locked) → click **Connect**
4. Uniswap shows your wallet address — you're connected

### Test sending
1. Have someone send SBC or USDC to your receive address (shown on the Receive screen)
2. Wait for the deposit to settle (~30–60 seconds). You'll see "Processing deposit…" then your balance updates.
3. Go to **Send**, enter an amount and recipient address, tap **Send**
4. The send is gasless — no fees, no ETH needed

## Status

**v0.9.1 — Full infrastructure migration, 8 issues closed, stateless MCP auth, lighthouse history, funder documented.**

Closes all 15 items from the November 27 field report. Security: approval null-sponsor bypass fixed, grant enforcement on `/send/prepare`, escrow deposit now requires nonce + txHash for replay protection, XSS hardening on all HTML pages. Speed: `pollingInterval: 200` on all receipt polling. New: `POST /budget/request` lets agents request budgets from sponsors (MCP: `request_budget`). Docs: `GET /openapi.json`, updated `/skill`, E2E validation script. 66 unit tests, 21 extension tests, 0 regressions. Previous: x402 payments (v0.8.3), BYOA (v0.8.2), paylink pre-funding (v0.8.1), five security fixes (v0.8.0).

- **Faucet protected** — rate-limited per IP and globally, drip amount locked at $0.01
- **Grants work end-to-end** — create → propose (auto-approved) → execute → spend tracked → over-grant → approval flow
- **Extension feature-complete** — grant management (view/create/revoke), paylink creation, approval notifications with approve/reject
- **Sponsor controls** — revoke grants, approve/reject transactions, all signature-verified
- **Agent experience** — portable signing code, correct 404 hints, accurate balance notes

38 tests passing (20 lighthouse + 18 agent). Gasless settlement working on mainnet.

See `BRAIN.md` for everything we've learned and `CHANGELOG.md` for what's changed.

## How it works

One balance. One number. Dollars.

Deposits land on Base (USDC, SBC) or Radius (SBC). The extension auto-settles everything to SBC on the Radius SimpleAccount — the only balance the user sees. Settlement happens in the background; unsettled funds are not displayed.

### Gasless architecture

The wallet's EOA never sends a raw transaction. Everything flows through SimpleAccount UserOps sponsored by the paymaster:

| Flow | Mechanism | Status |
|------|-----------|--------|
| **Send** (Radius) | SA UserOp → SBC.transfer | ✅ Working |
| **EOA→SA consolidation** (Radius) | EIP-3009 TransferWithAuthorization, signed off-chain | ✅ Working |
| **Base→Radius settlement** | EIP-2612 permit + 4-call batch UserOp (permit→transferFrom→approve→escrow.open) | ✅ Working |
| **Solana receive** | Display address, manual send | ✅ Address shown (no auto-settle — swap API doesn't support Solana-origin) |

### Settlement flow (Base → Radius)

```
EOA on Base holds USDC/SBC
  │
  ├─ EOA signs EIP-2612 permit (off-chain, zero gas)
  │
  └─ SA submits sponsored UserOp with 4 calls:
       1. token.permit(EOA→SA)        — set allowance
       2. token.transferFrom(EOA→SA)  — pull tokens into SA
       3. token.approve(escrow)       — approve escrow
       4. escrow.open(order)          — open cross-chain order
                                        (msg.sender == SA == swapper ✓)
  │
  └─ Solver fills on Radius (~5-60s) → SBC arrives in SA
```

## Project structure

```
packages/
  core/       Chain config, vault, balance, send, settle, history
  extension/  WXT MV3 Chrome extension (React + Tailwind)
workers/
  relay/      Cloudflare Worker — bundler/paymaster proxy with calldata policy
```

## Development

```bash
pnpm install
pnpm dev          # WXT dev mode (hot reload)
pnpm build        # Production build → packages/extension/.output/chrome-mv3/
```

Load the built extension in Chrome: `chrome://extensions` → Developer mode → Load unpacked → select `.output/chrome-mv3/`.

## Architecture

- **Home chain:** Radius (id 723487). The dollar balance is SBC there (6 decimals).
- **Sends:** SimpleAccount UserOps, sponsored by the SBC paymaster through the relay Worker. Users pay nothing.
- **Receives:** deposits on Base or Radius are auto-settled to SBC on Radius via the swap venue (swap.stablecoin.xyz) and ERC-7683 cross-chain escrow. Solver fills on Radius within ~5-60s.
- **Keys:** BIP-39 mnemonic → BIP-44 derivation. EVM key at `m/44'/60'/0'/0/0`, Solana at `m/44'/501'/0'/0'`. Encrypted with AES-256-GCM, unlocked via WebAuthn PRF (Touch ID) or password fallback.
- **Relay:** Cloudflare Worker at `relay.superdupersimple.com`. Proxies bundler/paymaster RPCs with calldata policy enforcement. Validates auth headers on every request. Allows only allowlisted token operations (transfer, transferFrom, approve, permit) and escrow operations (open, openFor).

## Design principles

Teenage Engineering meets finance. Every decision serves simplicity:

- **One balance.** The number at the top is your dollars. That's it.
- **One address.** Your receive address is the same on every chain. No chain picker.
- **Zero jargon.** No "Base", "Radius", "SBC", "gas", "token", "network" anywhere the user can see. Deposits say "Processing deposit…", not "Settling $0.33 SBC from Base…".
- **No excess.** No shadows, no extra icons, no emoji, no decorative elements. Flat, clean borders. Every pixel earns its place.
- **Calm errors.** Validation is inline and human: "Exceeds balance ($1.22)", not "insufficient funds error 0x…".
- **No debug in production.** Debug UI is behind `import.meta.env.DEV` or removed before commit. Never wire debug data through the production state tree.

## dApp connectivity

Simple implements EIP-6963 (Multi Injected Provider Discovery) and EIP-1193 (JSON-RPC Provider). DApps detect Simple automatically through the standard wallet detection protocol.

| Component | What it does |
|-----------|-------------|
| **Inpage provider** | Injected into every page. Announces via `eip6963:announceProvider`. Implements `request()`, `on()`, `removeListener()`. |
| **Content script** | Bridges page ↔ background via `window.postMessage` ↔ `chrome.runtime`. |
| **Approval popup** | Connect, Sign Message, Sign Typed Data — each gets a clean approval screen. |

Supported methods: `eth_requestAccounts`, `eth_accounts`, `eth_chainId`, `personal_sign`, `eth_signTypedData_v4`, `wallet_switchEthereumChain`, plus read-only RPC proxying to Radius.

**Tested on:** Uniswap (app.uniswap.org) — wallet detected via EIP-6963, connect flow works end-to-end including unlock-first when wallet is locked.

## Security

- Keys encrypted at rest, zeroed from memory after signing
- Paymaster and swap API keys never in the extension, only in Worker secrets
- Calldata inspection: relay validates every UserOp against an allowlist of selectors and target contracts
- Auth headers (address + timestamp + signature) on every relay request
- dApp provider requires explicit user approval for connect and signing — no auto-approve

### v0.8.2 security controls

| Endpoint | Protection |
|----------|-----------|
| `POST /agent`, `/fund`, `/fund/batch` | IP rate limit (3/day) + global cap (500/day) |
| `POST /grants` | Sponsor signature + deposit verification |
| `POST /approve/:id/reject` | Sponsor signature required |
| `POST /approvals/:id/reject` | Sponsor signature required |
| `POST /reports/:id/approve` | Admin signature required |
| `GET /reports` | Admin signature in Authorization header |
| `POST /onboard` | Internal token only (from claim codes) |
| `POST /escrow/close` | Sponsor signature required |
| `POST /claim/create` | Sender signature + balance hold enforcement |
| `POST /claim/:id/fund` | txHash confirmation required before claim is redeemable |
| `POST /claim/:id` (redeem) | Rejects unfunded claims (HTTP 402) — faucet no longer pays |
| `/send/execute` | Per-address relay rate limit (50/day) + global (2000/day) |
| `/consolidate/submit` | Per-address relay rate limit (50/day) + global (2000/day) |
| `POST /agent` BYOA | Dedup check — rejects already-funded addresses |
| XSS in reports | HTML tags stripped, messages capped at 5000 chars |
