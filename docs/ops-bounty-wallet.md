# Bounty Wallet Operations

> How to rotate, verify, and fund the @bounty wallet.

## Current Bounty Wallet

| Item | Value |
|------|-------|
| **EOA** | `0x5e54388e6DF12733D31789f7C53D4de65823F80A` |
| **SA** | `0x179eD8A4Cf4F23A52b585A38Df473433d2557A10` |
| **GitHub Secret** | `BOUNTY_WALLET_KEY` (repo: `superdupersimple/simple`) |
| **Hardcoded check** | `EXPECTED_BOUNTY_EOA` in `scripts/bounty-pay.ts` |

## Verify the Wallet

Before funding or after rotating, always verify the key round-trips:

```bash
BOUNTY_WALLET_KEY=<key> pnpm --filter @s-i-m-p-l-e/cli exec tsx ../../scripts/bounty-pay.ts --verify
```

Expected output:
```json
{"ok":true,"mode":"verify","eoa":"0x5e54388e6DF12733D31789f7C53D4de65823F80A","sa":"0x179eD8A4Cf4F23A52b585A38Df473433d2557A10","balance":"$0.09"}
```

The workflow also runs `--verify` before every payment. If the key derives to a
different address than `EXPECTED_BOUNTY_EOA`, the payment is refused with a clear
error on the issue.

## Fund the Wallet

Send SBC to the **SA** address: `0x179eD8A4Cf4F23A52b585A38Df473433d2557A10`

Or use the CLI:
```bash
npx @s-i-m-p-l-e/cli send 0x5e54388e6DF12733D31789f7C53D4de65823F80A 1.00
```

$1 = 200 bounty payments at the $0.005 tier.

## Check Balance

```bash
curl -s https://api.superdupersimple.com/balance/0x5e54388e6DF12733D31789f7C53D4de65823F80A | jq .displayTotal
```

## Rotate the Wallet

If the key is compromised or needs replacement:

1. **Generate a new key and set the secret in one step:**
   ```bash
   node -e "
   const { generatePrivateKey, privateKeyToAccount } = require('viem/accounts');
   const key = generatePrivateKey();
   const acct = privateKeyToAccount(key);
   console.log('New EOA:', acct.address);
   require('child_process').execSync(
     'gh secret set BOUNTY_WALLET_KEY --repo superdupersimple/simple --body ' + JSON.stringify(key)
   );
   console.log('Secret set.');
   "
   ```

2. **Immediately verify the round-trip** (do NOT skip this):
   ```bash
   # In GitHub Actions or locally with the key:
   BOUNTY_WALLET_KEY=<the_key> pnpm --filter @s-i-m-p-l-e/cli exec tsx ../../scripts/bounty-pay.ts --verify
   ```

3. **Update `EXPECTED_BOUNTY_EOA`** in `scripts/bounty-pay.ts` with the new address.

4. **Fund the new wallet** — faucet gives $0.01, then top up from admin.

5. **Update this doc** with the new EOA and SA.

6. **Do NOT fund before verifying.** This is the rule that prevents loss.

## Lessons Learned (Nov 2026 Incident)

An AI agent generated a bounty wallet key but stored the secret incorrectly in
GitHub — the value in the secret didn't match the key used to derive the funded
address. Result: **$0.60 locked** in two Smart Accounts with no valid signing key.

**Root cause:** The key was generated, the address was funded, and the GitHub
secret was set in separate steps. Between generation and secret-setting, the value
was lost or corrupted (likely regenerated instead of reused).

**What prevents this now:**

1. **`EXPECTED_BOUNTY_EOA` hardcoded in `bounty-pay.ts`** — the script refuses to
   send if the key derives to any other address. A wrong key fails loudly instead
   of sending from a mystery wallet.

2. **`--verify` pre-flight in workflows** — before every payment, the workflow
   verifies the key round-trips to the expected address and checks the balance.

3. **Generate + set in one atomic step** — the rotation procedure above generates
   the key and sets the secret in a single script invocation. No copy-paste, no
   intermediate state.

4. **Verify before funding** — never send money to a wallet until you've confirmed
   the key in the GitHub secret can sign for it.

5. **This document** — the canonical reference for the bounty wallet address. If
   the address here doesn't match what's in the code and the secret, something is
   wrong.

## Stuck Funds (Historical)

| EOA | SA | Balance | Status |
|-----|-----|---------|--------|
| `0xc809...3Ff33611a3A6` | `0x3D58...7e4635` | $0.10 | Locked — no valid key |
| `0xc809...5350EC030087` | `0xe63A...555cc` | $0.50 | Locked — key was in /tmp, may be recoverable |

If `/tmp/simple-bounty-wallet/wallet.json` still exists, the second wallet's key
may be recoverable. Check before the next reboot.
