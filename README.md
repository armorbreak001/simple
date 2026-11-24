# Simple

A dollar wallet that just works. No fees. No gas. No jargon.

Simple is a Chrome/Brave browser extension that lets normal people hold, send, and receive dollars. Under the hood it's SBC on Radius, but users never see that. They see a dollar balance, a send button, and a receive QR code.

## What it does

- **Hold dollars** — your balance shows as `$124.50`, not tokens or chains
- **Send for free** — type an amount, paste an address, done. Fee: $0.00
- **Receive from anywhere** — Base, Solana, or the Dollar Network. Send USDC, SBC, cfUSD, or USDGLO and it auto-converts to your dollar balance
- **Self-custody** — your keys live on your device, encrypted with Touch ID or a password. Simple never has access to your money

## Status

**Early build.** The extension scaffold is working (WXT MV3 + React + Tailwind). The core transaction flows are proven on mainnet with test scripts. The UI is placeholder — wallet creation, balance polling, and real sends are next.

See `BRAIN.md` for everything we've learned and `CHANGELOG.md` for what's changed.

## Project structure

```
packages/
  core/       Chain config, vault crypto, UserOp builders
  extension/  WXT MV3 Chrome extension (React + Tailwind)
workers/
  relay/      Cloudflare Worker paymaster proxy (not started)
spikes/       Mainnet test scripts and evidence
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
- **Sends:** SimpleAccount UserOps, sponsored by the SBC paymaster through a Cloudflare relay Worker. Users pay nothing.
- **Receives:** deposits on Base, Solana, or Radius are auto-swapped to SBC on Radius through the swap venue (swap.stablecoin.xyz). The venue pays swap gas.
- **Keys:** BIP-39 mnemonic → BIP-44 derivation. EVM key at `m/44'/60'/0'/0/0`, Solana at `m/44'/501'/0'/0'`. Encrypted with AES-256-GCM, unlocked via WebAuthn PRF (Touch ID) or password fallback.
- **Relay:** a Cloudflare Worker holds the paymaster and swap partner keys. The extension never touches them. The Worker inspects calldata and enforces rate limits.

## Security

- Keys encrypted at rest, zeroed from memory after signing
- Paymaster and swap API keys never in the extension, only in Worker secrets
- Calldata inspection: the relay only sponsors `SBC.transfer` calls
- Rate limits per wallet and per IP via Durable Objects
- No `window.ethereum` provider — no dapp attack surface in v1
