# Simple — Brain

Everything we've learned, so we don't learn it twice. Updated as we go.

## Chain behavior (learned from mainnet spikes, 2026-11-24)

### Radius (home chain, id 723487)
- **Gas model:** legacy only. `maxFeePerGas` must equal `maxPriorityFeePerGas`. EIP-1559 fields cause failures.
- **SBC is gas:** EOAs holding SBC can pay gas through Turnstile conversion. About 0.01 SBC converts to 0.0099 RUSD for gas. SBC is effectively the native token for users.
- **`eth_getBalance` lies:** it returns an inflated number that includes the Turnstile conversion estimate. Use `rad_getBalanceRaw` for real RUSD.
- **`eth_getLogs` range limits:** fails at about 1600 blocks per second. Poll receipts with the bundler's `pimlico_getUserOperationStatus` instead of scanning logs.
- **EntryPoint is custom:** `0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F`, not the canonical v0.7 address. The canonical one will not work.
- **SimpleAccount is the right account type.** SBC docs recommend it. Kernel v3.1 on Radius is unverified. Every successful sponsored send used SimpleAccount.
- **SimpleAccountFactory:** `0x7d8fB3E53d345601a02C3214e314f28668510b03`
- **SBC token:** `0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb`, 6 decimals (not 18 like Base).
- **Bundler receipt lag:** `eth_getUserOperationReceipt` returns null for about 2 minutes after a UserOp lands on Radius, even though the tx executed. Cause unknown. Design the UI for this delay.
- **`EntryPoint.getNonce` anomaly:** read 0 after a UserOp executed. Cause unknown. Don't rely on nonce reads for confirmation.
- **Paymaster:** `0xeAe0528eCfa059D96421268dc8FaeC7DcAf5b9F0` (selected by the endpoint). Deposit was 0.0204 RUSD as of 2026-11-24. Owner `0xbb46C0C1792d7b606Db07cead656efd93b433222` controls withdrawals.
- **Contract accounts can't pay gas from SBC.** An unsponsored UserOp from a SimpleAccount fails with `AA21`. Only EOAs get Turnstile conversion. Smart accounts need the paymaster.

### Base (receive chain, id 8453)
- **Kernel v3.1 works.** ECDSA owner, `toKernelSmartAccount({version:"0.3.1"})` with `permissionless`. Deployed and sent SBC, paymaster-sponsored.
- **SBC paymaster sponsors any ERC-20 call**, not just SBC transfers. A zero-amount USDC transfer from the Kernel was sponsored. This means USDC approves and swaps can be gasless too.
- **SBC token:** `0xfdcC3dd6671eaB0709A4C0f3F53De9a333d80798`, 18 decimals (12 more than Radius).
- **USDC:** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, 6 decimals.
- **Paymaster:** `0x122a75a246BD8d9D2C1d5a1581529CC2e7365e92`. We funded it with 0.0001 ETH. Owner unknown (need to check).
- **Gas limits that work for Kernel deploy + SBC transfer:** pre 50k, ver 500k, call 200k, pmVer 100k, pmPost 50k.
- **Gas limits that work for Radius SimpleAccount sponsored send:** pre 25k, ver 240k, call 150k, pmVer 60k, pmPost 30k. Call limit of 60k causes `success: false`.

### Solana (receive chain)
- **SBC mint:** `DBAzBUXaLj1qANCseUPZz4sp9F8d2sc78C4vKjhbTGMA`, 9 decimals.
- **`@solana/web3.js` v2 broke `Keypair`.** Pin to v1.
- **`bs58` ESM export mismatch.** Store Solana secrets as JSON byte arrays instead of base58.

## Swap venue (swap.stablecoin.xyz, learned 2026-11-24)

### How it works
- **Two flow types:** "par" (1:1, solver inventory) and "redeem/buy" (may be DEX-priced via KyberSwap).
- **USDC→SBC on Base is par (1:1).** Uses `/api/base/swap` with an RFQ order + EIP-2612 permit. Solver pays gas.
- **SBC→USDC on Base is DEX-priced.** Uses `/api/base/redeem`. Rate depends on KyberSwap. When Kyber is rate-limited (429), quoting fails entirely.
- **Cross-chain (Base↔Radius, Radius↔Solana):** escrow flow via `/api/xchain/evm-origin/open/build`. Approve + open on the source chain, solver delivers on the destination. Settlement about 295 seconds per config, but observed faster (35-66 seconds in tests).
- **Solver inventory matters:** `SBC: 5293`, `USDC: 2252`, `cfUSD: 4910`, `USDGLO: 5004` as of 2026-11-24. Per-fill cap about $1001, max outstanding $5000.
- **Quote anomaly at small amounts:** 0.01 SBC quoted 0.013879 USDC (rate 1.39). At 0.1+ SBC the rate is about 0.9998. Don't size below 0.1 for tests.
- **No `ok` field in API responses.** The swap app bundle's wrapper (`yC`) adds `ok: r.ok` from the HTTP status. Check `resp.ok` and `body.error`, not `body.ok`.
- **`/api/prepare` and `/api/instructions` return 404 on mainnet.** Don't depend on them.
- **Partner key is bearer, no scopes.** Soft launch: quotes return 200 for made-up keys. The key goes in `x-api-key` header.

### Signing
- **RFQ order:** EIP-712, domain `{name: "BraleRfqSwap", version: "1", chainId, verifyingContract: router}`. Type `RfqOrder` with fields: user, inputToken, inputAmount, outputToken, minOutputAmount, solver, deadline, nonce. Nonce from `router.nonces(user)`.
- **EIP-2612 permit:** standard `Permit(owner,spender,value,nonce,deadline)`. Spender is the router for swaps, the solver for gas buys. Nonce from `token.nonces(owner)`.
- **SBC permit domain on Base:** `{name: "Stable Coin", version: "1", chainId: 8453, verifyingContract: SBC}`.
- **USDC permit domain on Base:** `{name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC}`. Note version "2".
- **Serialized order for API:** all uint256 fields as strings, not BigInts.
- **Permit signature split:** `v = parseInt(sig.slice(130,132), 16)`, add 27 if < 27. `r = sig[2:66]`, `s = sig[66:130]`.

### Cross-chain flow
1. `POST /api/xchain/evm-origin/open/build` with `{src, dst, inSym, outSym, uiAmount, recipient, recipientSol?}`
2. `approve(escrow, amount)` on source chain (gas-paying tx)
3. `escrow.open(orderId, ...)` on source chain (gas-paying tx)
4. Poll `/api/xchain/status/{orderId}?rail={src}->{dst}` until `claimed`
- Radius escrow: `0xd6b99696C2A1363b30B47b850027d38fe177FC55`
- Base escrow: `0x4F0c8045479DD9163977f3511c11a13D0dD666da`

### Gas buying with SBC
1. `GET /api/gas/quote?chain=base&in=SBC&amount=X`
2. Sign EIP-2612 permit for SBC (spender = solver, not router)
3. `POST /api/gas/buy` with `{user, in, amount, deadline, v, r, s, quotedOut, quotedAt}`
- Minimum top-up $0.50 as of 2026-11-24.

## Paymaster (api.aa.stablecoin.xyz)

- **URL pattern:** `https://api.aa.stablecoin.xyz/rpc/v1/{radius|base}/<apiKey>`
- **Call shape:** `pm_getPaymasterData` with `[serializedUserOp, entryPoint, chainIdHex, {calculateGasLimits: true}]`
- **Validates API keys.** A made-up key returns "Invalid API key".
- **On Base, sponsors any ERC-20 call,** not just SBC. Tested with USDC transfer.
- **On Radius, sponsors SBC transfers from SimpleAccounts.** Tested from zero-RUSD accounts.
- **Common errors:**
  - `AA21`: account didn't pay prefund (unsponsored account has no gas token)
  - `AA26`: verification gas too low for account deployment
  - `AA31`: paymaster deposit too low (the deposit in EntryPoint is insufficient)
  - `AA95`: out of gas (usually callGasLimit is 0 because the paymaster stub returned zeros)
- **Deposit is public, withdrawal is owner-only.** We funded both paymasters, but can't withdraw. Keep amounts small.
- **EntryPoint v0.7 only.** Rejects v0.6 with "EntryPoint not supported".

## Chrome MV3 extension patterns (from wallet research, 2026-11-24)

Sources: Rabby (open source), MetaMask (open source), Phantom (interviews and bug reports), Coinbase Wallet/Base App (public docs), Solwall (open source), Cairn Wallet (open source), Guardian Security pentest guide, eyeo MV3 blog, WalletProbe academic study.

### Service worker lifecycle (the #1 MV3 problem)

1. **The service worker dies.** Chrome can terminate it after 30 seconds of inactivity. Every wallet has been bitten by this.
2. **Persist state before resolving.** MetaMask learned that if you resolve an action before `chrome.storage.local.set` completes, the service worker can die in between and the state is lost. Their fix: persist upstream in the controller multiplex, before the action promise resolves. ([MetaMask PR #15978](https://github.com/MetaMask/metamask-extension/pull/15978))
3. **Chrome dropped the 5-minute restart requirement** (circa 2023). MetaMask removed their keep-alive and action-queue complexity as a result. ([MetaMask PR #21385](https://github.com/MetaMask/metamask-extension/pull/21385), [PR #21410](https://github.com/MetaMask/metamask-extension/pull/21410))
4. **Rabby's keep-alive:** message listener + tab activation trigger + offscreen document pinging every 5 seconds. The offscreen document is for hardware wallet WebHID/WebUSB, which service workers can't access.
5. **Cold-start race condition:** Phantom had a bug where the approval popup opens before the service worker has fully bootstrapped. The popup renders but has no transaction data → black screen. Fix: implement a handshake mechanism with message queuing so cold-start requests don't race initialization. ([shapeshift/web #11858](https://github.com/shapeshift/web/issues/11858))
6. **UI stall on cold start:** MetaMask's UI depends on background state. When the service worker is dead and the popup opens, the user stares at a loading screen. Their plan: read state from `chrome.storage.local` for instant rehydration, then push updates when the connection is live. ([MetaMask #18054](https://github.com/MetaMask/metamask-extension/issues/18054))
7. **For Simple:** we're simpler than MetaMask, but the same rule applies. Read balance from `chrome.storage.local` immediately on popup open. Never wait for the service worker to be ready before showing the UI.

### Key storage and security

1. **Encrypted vault in `chrome.storage.local`.** Every serious wallet does this: AES-256-GCM, key derived from user password via Argon2id (Solwall: t=3, m=64 MiB, p=1) or PBKDF2-SHA256 (Cairn: 600k iterations, MetaMask: `@metamask/browser-passworder`).
2. **Derived AES key in `chrome.storage.session`.** Session storage is memory-only, cleared on browser exit/lock/update. Set `setAccessLevel("TRUSTED_CONTEXTS")` so content scripts and pages can't read it. This lets the wallet stay unlocked when Chrome stops an idle service worker.
3. **Never store the plaintext password.** Rabby and Solwall keep only the derived AES key in session, not the password itself.
4. **Biometric unlock is a password wrapper.** Rabby creates a WebAuthn credential that encrypts the user's password. On biometric unlock, the credential decrypts the password, which then decrypts the vault. Solwall does the same with `chrome.storage.session`.
5. **Zero key buffers after signing.** The key exists for microseconds. Sign, then `zeroize(privateKey)`. The network tab should never show a key. ([ijlan.dev blog](https://ijlan.dev/blog/on-device-signing-mv3))
6. **Sign only in the service worker.** The popup UI and content scripts never see key material. The popup sends a message, the service worker signs, and the signed result comes back.
7. **For Simple:** we use WebAuthn PRF to derive the AES key directly (no password-encrypted-by-biometric indirection). The AES key goes in `chrome.storage.session` with `TRUSTED_CONTEXTS`. The vault ciphertext goes in `chrome.storage.local`. Password fallback if PRF is unavailable.

### Message passing and trust boundaries

1. **"Assume messages from content scripts are crafted by an attacker."** (Chrome docs, quoted by Guardian Security)
2. **Four isolation boundaries** (from Rabby): MAIN world (page JS), ISOLATED world (content script), Extension context (service worker), Offscreen document.
3. **Validate every sender.** Check `sender.id` matches the extension's own ID. Check `sender.url` for origin. Never trust message content for the sender's identity.
4. **Rabby's `BroadcastChannelMessage`** for cross-world communication within the same page, and `PortMessage` via `chrome.runtime.connect()` for content script ↔ background.
5. **Origin-based dApp permissions.** Rabby requires password re-entry for non-whitelisted transactions.
6. **For Simple:** v1 has no `window.ethereum` provider and no dApp integration. No content scripts inject anything. The only message path is popup ↔ service worker. This eliminates most of the attack surface that MetaMask and Rabby have to defend.

### Content Security Policy

1. **MV3 defaults:** `script-src 'self'; object-src 'self'`. Cannot add external script sources.
2. **`wasm-unsafe-eval`** is needed for WASM crypto (Rabby uses it). Avoid if possible; use pure JS alternatives (`@noble/hashes` scrypt instead of `hash-wasm` Argon2id).
3. **Solwall's CSP:** `default-src 'none'` baseline with `base-uri`, `form-action`, `frame-src`, `frame-ancestors` all `'none'`. Broad `connect-src` for custom RPCs (documented trade-off).
4. **For Simple:** target `default-src 'none'; script-src 'self'; connect-src https:; style-src 'self' 'unsafe-inline'; img-src 'self' data:`. No WASM, no eval.

### Deployment and release

1. **Chrome review constrains deployment.** Phantom releases weekly for the Chrome extension. Hotfixes take under 4 hours but are painful. Mobile apps have the same constraint.
2. **Feature flags as kill switches.** Phantom uses PostHog feature flags for remote control since they can't deploy on demand. "Feature flags are crucial for us." ([PostHog case study](https://posthog.com/customers/phantom))
3. **Targeted hotfixes only.** Minimum code delta. Targeted testing on the area of change, plus a broad smoke test.
4. **For Simple:** plan for feature flags from the start. The relay Worker can serve a simple config endpoint. Flag the auto-swap engine, the agent wallet, and each receive chain independently.

### UX patterns for non-crypto users

1. **Coinbase redesigned onboarding in 2024: passkey/biometric login, invisible backup to iCloud/Google Drive, under 90 seconds to first transaction.** No seed phrase shown. This is the bar.
2. **"Value-first sequencing."** Show the user what they're getting before asking them to do anything. Progressive disclosure: blockchain concepts only when needed, not at signup.
3. **Language swaps that reduce cognitive load:**
   - TxHash → Transaction ID or Receipt
   - Sign → Confirm or Approve
   - Mint → Create or Claim
   - Gas → Network fee (or hide it entirely if it's $0.00)
   - Nonce → hide from most users
   - Slippage tolerance → Maximum price change you accept
4. **Wrong network / disconnected / locked states** each need their own calm UI. Never show a raw error.
5. **Base App's lesson (2025-2026):** they tried to become a superapp (social feed + mini-programs + wallet). It confused users. They went back to being a wallet. Don't add features that dilute the core value.
6. **For Simple:** we show dollars, a send button, and a receive QR code. No jargon anywhere the user can see. The chain picker in Receive says "Dollar Network" not "Radius". The only time we mention blockchain is in the help/security page, behind a tap.

### Transaction safety

1. **WalletProbe study (2025):** tested 39 wallet extensions. All could be abused. 12 supported `eth_sign` without warnings, 29 missed approvals, 33 showed non-compliant data without warning.
2. **Rabby simulates every transaction** and shows the user what will change before signing.
3. **For Simple:** v1 only signs SBC `transfer` calls. The relay Worker enforces this with calldata inspection. There is no arbitrary signing, no dApp provider, no `eth_sign`. The attack surface is narrow by design.

### Clipboard and input security

1. **CVE-2022-32969 "Demonic" (MetaMask):** a recovery phrase typed into an input field was saved to disk by Firefox/Chromium session restore. Never use a standard `<input>` for seed phrases.
2. **Clipboard:** seeds and passwords should not stay on the clipboard. Clear after a short timeout.
3. **Heap snapshots:** an attacker with DevTools access can snapshot the popup's heap and search for secrets. Zero buffers and avoid keeping secrets in React state.
4. **For Simple:** the seed phrase is shown once at creation, with a copy button that clears the clipboard after 60 seconds. It's never stored in React state — it's rendered from a ref and zeroed immediately after the user dismisses the screen.

## Mistakes we made (so we don't repeat them)

1. **Checked `body.ok` instead of `resp.ok`** for swap API calls. The API doesn't return an `ok` field. Cost: leg 1 of the round trip appeared to fail when it had already submitted.
2. **Used `eth_getBalance` on Radius** to check RUSD. It's inflated by Turnstile. Use `rad_getBalanceRaw`.
3. **Set callGasLimit to 60k for a Radius SBC transfer.** The transfer succeeded but returned `success: false`. Raised to 150k.
4. **Assumed the canonical EntryPoint v0.7 address works on Radius.** It doesn't. Radius has a custom one.
5. **Used `@solana/web3.js` v2** which removed `Keypair`. Pin to v1.
6. **Tried to use `bs58` ESM default export.** It doesn't have one. Store Solana secrets as JSON byte arrays.
7. **Didn't fund the paymaster deposit** before testing sponsored sends. Every send failed with `AA31`.
8. **Sized a test at 0.01 SBC** and got a 1.39x quote from the DEX. The venue has a minimum-size artifact. Test at 0.1+ SBC.
