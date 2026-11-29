# Paymaster Funding Guide

Every transaction on Simple is **gasless** — a paymaster sponsors the gas via the ERC-4337 EntryPoint on Radius. When the paymaster deposit runs out, all transactions fail with `AA31 paymaster deposit too low`.

## Quick Reference

| Item | Value |
|------|-------|
| **Paymaster** | `0xeAe0528eCfa059D96421268dc8FaeC7DcAf5b9F0` |
| **EntryPoint** | `0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F` |
| **Chain** | Radius (723487) |
| **Gas token** | RUSD (native, 18 decimals) |
| **Cost per UserOp** | ~$0.0002 RUSD |
| **AA endpoint** | `https://api.aa.stablecoin.xyz/rpc/v1/radius/<API_KEY>` |
| **Paymaster owner** | `0xbb46C0C1792d7b606Db07cead656efd93b433222` |

## How to Refill

### Option A: Script (recommended)

```bash
# 1. Send SBC to any EOA on Radius
#    The Turnstile auto-converts SBC → RUSD

# 2. Run the script (deposits all available RUSD minus gas, or specify amount)
ADMIN_KEY=0x<private-key-of-eoa-with-sbc> npx tsx scripts/fund-paymaster.ts

# 3. Or specify an amount (batch in ≤10 RUSD chunks due to Turnstile limit)
ADMIN_KEY=0x<key> npx tsx scripts/fund-paymaster.ts 10
```

### Option B: Manual transaction

Send a transaction on Radius (chain 723487):

- **To:** `0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F` (EntryPoint)
- **Value:** Amount of RUSD to deposit
- **Data:** `0xb760faf9000000000000000000000000eae0528ecfa059d96421268dc8faec7dcaf5b9f0`
- **Tx type:** Must be **legacy** (Radius rejects EIP-1559)
- **Gas limit:** 60,000

## Sizing Guide

| RUSD Deposited | UserOps Funded | Enough For |
|---------------|----------------|------------|
| 1 RUSD | ~4,900 txs | Light testing, single agent |
| 5 RUSD | ~24,500 txs | 100-agent swarm test |
| 10 RUSD | ~49,000 txs | 1K-agent swarm test |
| 100 RUSD | ~490,000 txs | 100K-agent swarm test |

## How to Check the Deposit

```bash
# On-chain query (the relay /health/paymaster does NOT report this)
curl -s -X POST "https://rpc.radiustech.xyz" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_call","params":[{"to":"0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F","data":"0x70a08231000000000000000000000000eae0528ecfa059d96421268dc8faec7dcaf5b9f0"},"latest"],"id":1}' \
  | python3 -c "import sys,json; v=int(json.load(sys.stdin)['result'],16); print(f'{v/1e18:.4f} RUSD (~{int(v/(206493*985998816))} UserOps)')"
```

## Important Details

### Turnstile (SBC → RUSD conversion)
- EOAs holding SBC on Radius get automatic Turnstile conversion to RUSD
- **Per-transaction limit: ~10 RUSD.** For larger deposits, batch in chunks of 10
- Conversion rate: ~0.99 RUSD per SBC (~1% fee)
- SAs (Smart Accounts) do NOT get Turnstile — only EOAs

### Transaction type
- Radius uses **legacy gas only** (`maxFeePerGas` must equal `maxPriorityFeePerGas`)
- EIP-1559 (type 2) transactions are rejected with "Internal Server Error"
- The `fund-paymaster.ts` script handles this automatically

### Deposit is public, withdrawal is owner-only
- Anyone can call `EntryPoint.depositTo(paymaster)` to add funds
- Only the paymaster owner (`0xbb46...`) can withdraw
- This means deposits are effectively permanent unless the owner withdraws

### Deadlock scenario
If the paymaster is empty AND all SBC is in Smart Accounts (not EOAs):
1. SAs can't send without the paymaster
2. The paymaster can't be refilled without RUSD
3. **Break the deadlock:** Send SBC from an external source to an EOA, then deposit via Turnstile

## History

| Date | Event | Deposit After |
|------|-------|---------------|
| 2026-11-24 | Initial deposit by SBC team | 0.0204 RUSD |
| 2026-11-29 | Depleted by L4 blast (10,509 txs) | 0.0004 RUSD |
| 2026-11-29 | Refilled via fund-paymaster.ts | 99.5 RUSD |
