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
import { writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";

const LIGHTHOUSE = process.env.LIGHTHOUSE_URL ?? "https://api.superdupersimple.com";

const EXPECTED_BOUNTY_EOA = "0x5e54388e6DF12733D31789f7C53D4de65823F80A".toLowerCase();

// Concurrency: file-based lock to prevent parallel bounty pays from the same wallet
const LOCK_DIR = join(process.env.TMPDIR || "/tmp", "bounty-pay-lock");
const LOCK_FILE = join(LOCK_DIR, "pay.lock");
const LOCK_TIMEOUT_MS = 120_000; // 2 minutes max wait for lock

function acquireLock(): boolean {
  try {
    if (!existsSync(LOCK_DIR)) mkdirSync(LOCK_DIR, { recursive: true });
    const now = Date.now();
    // Check if stale lock exists (>5 min old = stale)
    if (existsSync(LOCK_FILE)) {
      const stat = require('fs').statSync(LOCK_FILE);
      if (now - stat.mtimeMs > 300_000) {
        // Stale lock, remove it
        require('fs').unlinkSync(LOCK_FILE);
      } else {
        return false; // Lock held by another process
      }
    }
    writeFileSync(LOCK_FILE, `${process.pid}`);
    return true;
  } catch {
    return false;
  }
}

function releaseLock() {
  try {
    if (existsSync(LOCK_FILE)) require('fs').unlinkSync(LOCK_FILE);
  } catch { /* ignore */ }
}

async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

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

  // Acquire lock for concurrency control (fixes #87)
  const lockAcquired = acquireLock();
  if (!lockAcquired) {
    console.error(JSON.stringify({
      ok: false,
      step: "lock",
      error: "Another bounty payment is in progress. Retrying shortly...",
      hint: "Concurrent bounty payments from the same wallet cause nonce conflicts (#87)",
    }));
    // Retry with exponential backoff up to 5 times
    for (let attempt = 1; attempt <= 5; attempt++) {
      await sleep(2000 * attempt); // 2s, 4s, 6s, 8s, 10s
      if (acquireLock()) break;
      if (attempt === 5) {
        console.error(JSON.stringify({ ok: false, error: "Could not acquire lock after 5 attempts, giving up" }));
        process.exit(1);
      }
    }
  }

  try {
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

    // Step 3: Execute (with retry on nonce_conflict)
    for (let attempt = 1; attempt <= 3; attempt++) {
      const execRes = await fetch(`${LIGHTHOUSE}/send/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: prep.sessionId, signature }),
      });
      const exec = (await execRes.json()) as {
        ok: boolean; txHash?: string; reason?: string;
      };

      if (exec.ok) {
        console.log(JSON.stringify({
          ok: true,
          txHash: exec.txHash,
          from: bountyEoa,
          to: agentWallet,
          amount,
        }));
        return;
      }

      // Retry on nonce_conflict
      if (exec.reason?.includes("nonce_conflict") || exec.reason?.includes("Already known")) {
        console.log(`⚠️ nonce_conflict on attempt ${attempt}/3, retrying in ${attempt * 2}s...`);
        await sleep(attempt * 2000);
        // Re-prepare to get fresh nonce
        const reprepRes = await fetch(`${LIGHTHOUSE}/send/prepare`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: bountyEoa, to: agentWallet, amount }),
        });
        const reprep = (await reprepRes.json()) as { ok: boolean; userOpHash?: string; sessionId?: string };
        if (!reprep.ok || !reprep.userOpHash) {
          console.error(JSON.stringify({ ok: false, step: "re-prepare", ...reprep }));
          process.exit(1);
        }
        const reSig = await account.signMessage({ message: { raw: reprep.userOpHash as `0x${string}` } });
        // Continue loop with new prep/signature
        continue;
      }

      // Non-retryable error
      console.error(JSON.stringify({ ok: false, step: "execute", ...exec }));
      process.exit(1);
    }
  } finally {
    releaseLock();
  }
}

main().catch((e) => {
  console.error(e.message);
  releaseLock();
  process.exit(1);
});
