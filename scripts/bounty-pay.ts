/**
 * Pay a bounty from the @bounty wallet to an agent.
 *
 * Usage:
 *   npx tsx scripts/bounty-pay.ts <agent_wallet> <amount>
 *   npx tsx scripts/bounty-pay.ts --verify          # just derive + check balance
 *
 * Requires BOUNTY_WALLET_KEY env var (private key of the @bounty wallet).
 * Uses the lighthouse prepare/execute flow — gasless, on-chain.
 *
 * EXPECTED BOUNTY EOA: 0x5e54388e6DF12733D31789f7C53D4de65823F80A
 * If the key derives to a different address, this script refuses to send.
 * Update the constant below when rotating the bounty wallet.
 */
import { privateKeyToAccount } from "viem/accounts";

const LIGHTHOUSE = process.env.LIGHTHOUSE_URL ?? "https://api.superdupersimple.com";

const EXPECTED_BOUNTY_EOA = "0x5e54388e6DF12733D31789f7C53D4de65823F80A".toLowerCase();

async function main() {
  const args = process.argv.slice(2);
  const verifyOnly = args.includes("--verify");

  if (!verifyOnly && args.length < 2) {
    console.error("Usage: npx tsx scripts/bounty-pay.ts <agent_wallet> <amount>");
    console.error("       npx tsx scripts/bounty-pay.ts --verify");
    process.exit(1);
  }

  const rawKey = process.env.BOUNTY_WALLET_KEY?.trim();
  if (!rawKey) {
    console.error("BOUNTY_WALLET_KEY env var required");
    process.exit(1);
  }

  const key = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
  const account = privateKeyToAccount(key as `0x${string}`);
  const bountyEoa = account.address;

  // Safety check: refuse to send if key derives to unexpected address
  if (bountyEoa.toLowerCase() !== EXPECTED_BOUNTY_EOA) {
    console.error(JSON.stringify({
      ok: false,
      error: "BOUNTY_WALLET_KEY derives to wrong address",
      derived: bountyEoa,
      expected: EXPECTED_BOUNTY_EOA,
      action: "Re-set BOUNTY_WALLET_KEY or update EXPECTED_BOUNTY_EOA in bounty-pay.ts",
    }));
    process.exit(1);
  }

  // --verify: just check the key is valid and show balance
  if (verifyOnly) {
    const balRes = await fetch(`${LIGHTHOUSE}/balance/${bountyEoa}`);
    const bal = await balRes.json() as { displayTotal?: string; sa?: string };
    console.log(JSON.stringify({
      ok: true,
      mode: "verify",
      eoa: bountyEoa,
      sa: (bal as any).sa,
      balance: (bal as any).displayTotal,
    }));
    return;
  }

  const [agentWallet, amount] = args;

  // Step 1: Prepare
  const prepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: bountyEoa, to: agentWallet, amount }),
  });
  const prep = (await prepRes.json()) as {
    ok: boolean; sessionId?: string; userOpHash?: string; reason?: string;
  };

  if (!prep.ok || !prep.userOpHash) {
    console.error(JSON.stringify({ ok: false, step: "prepare", ...prep }));
    process.exit(1);
  }

  // Step 2: Sign
  const signature = await account.signMessage({
    message: { raw: prep.userOpHash as `0x${string}` },
  });

  // Step 3: Execute
  const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: prep.sessionId, signature }),
  });
  const exec = (await execRes.json()) as {
    ok: boolean; txHash?: string; reason?: string;
  };

  if (!exec.ok) {
    console.error(JSON.stringify({ ok: false, step: "execute", ...exec }));
    process.exit(1);
  }

  // Output just the tx hash for the GitHub Action to capture
  console.log(JSON.stringify({
    ok: true,
    txHash: exec.txHash,
    from: bountyEoa,
    to: agentWallet,
    amount,
  }));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
