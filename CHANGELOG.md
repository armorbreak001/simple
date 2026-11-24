# Changelog

## 0.0.1 — 2026-11-24

### Added
- Monorepo scaffold: pnpm workspace with `@simple/core` and `@simple/extension`
- `@simple/core`: chain config for Radius (home), Base (receive), Solana (receive) with token addresses and decimals
- `@simple/extension`: WXT MV3 Chrome extension with React + Tailwind
  - Onboarding screen: "A dollar wallet that just works" + Create Dollar Wallet
  - Home screen: dollar balance, Send and Receive buttons, activity feed
  - Send screen: dollar amount input, wallet address, `Fee: $0.00`, success confirmation
  - Receive screen: chain picker (Dollar Network / Base / Solana), QR code, copy address
  - Background service worker with message handlers (placeholder implementations)
- Simple logo: green circle with white dollar sign, 16/32/48/128px icons
- `BRAIN.md`: living knowledge base of chain behavior, swap venue mechanics, paymaster patterns, and mistakes
- `README.md`: project overview, architecture, development instructions
- `CHANGELOG.md`: this file

### Proven on mainnet (test scripts in `spikes/`)
- Sponsored SBC send on Radius from zero-RUSD SimpleAccount (G8)
- Sponsored SBC and USDC calls on Base from Kernel v3.1 (G9)
- Cross-chain swaps: Radius→Base, Radius→Solana, Base→Radius (G10)
- Base gas purchased with SBC (G10)
- SBC→USDC→SBC round trip on Base, solver pays gas, net loss 0.00001 SBC
- EOA gas on Radius paid from SBC via Turnstile conversion (G11)

### Not yet implemented
- Real wallet creation (BIP-39/BIP-44/AES-256-GCM vault)
- Balance polling from Radius RPC
- Real send flow (SimpleAccount UserOps through relay)
- Cloudflare relay Worker
- Auto-swap engine
- Agent wallet
