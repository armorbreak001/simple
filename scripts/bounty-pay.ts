/**
 * Pay a bounty from the @bounty wallet to an agent.
 *
 * Usage: npx tsx scripts/bounty-pay.ts <agent_wallet> <amount>
 *
 * Requires BOUNTY_WALLET_KEY env var (private key of the @bounty wallet).
 * Uses the lighthouse prepare/execute flow — gasless, on-chain.
 */
import { privateKeyToAccount } from "viem/accounts";

const LIGHTHOUSE = process.env.LIGHTHOUSE_URL ?? "https://api.superdupersimple.com";

async function main() {
  const [agentWallet, amount] = process.argv.slice(2);

  if (!agentWallet || !amount) {
    console.error("Usage: npx tsx scripts/bounty-pay.ts <agent_wallet> <amount>");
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
