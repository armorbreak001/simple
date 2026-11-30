// Recover and sweep agent wallets from an HD seed file.
// Usage: npx tsx tests/swarm/sweep-from-seed.ts <seed-file> [--count N]
//
// Reads the mnemonic from the seed file, re-derives all agent keys,
// checks balances, and sweeps non-dust SAs back to lighthouse.
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync, appendFileSync } from "fs";
import { deriveKeys } from "../../packages/core/src/vault.js";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const SWEEP_TARGET = process.env.SWEEP_TO ?? "0x8D9ec16ECB2D47d3f4De222E85fB07f768518Bfb";
const TX_WAVE = parseInt(process.env.TX_WAVE ?? "50", 10);
const DUST_THRESHOLD = 2000n; // $0.002 in SBC 6-decimal units

function log(msg: string) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function safeFetch(url: string, opts?: RequestInit, retries = 3): Promise<any> {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, opts);
      const text = await res.text();
      try { return JSON.parse(text); } catch {
        if (i < retries - 1) { await sleep(2000 * (i + 1)); continue; }
        return { ok: false, reason: "html_error", raw: text.slice(0, 200) };
      }
    } catch (e: any) {
      if (i < retries - 1) { await sleep(2000 * (i + 1)); continue; }
      return { ok: false, reason: "fetch_error", message: e.message };
    }
  }
}

async function main() {
  const seedFile = process.argv[2];
  if (!seedFile) {
    console.error("Usage: npx tsx tests/swarm/sweep-from-seed.ts <seed-file> [--count N]");
    process.exit(1);
  }

  const countArg = process.argv.indexOf("--count");
  const seed = JSON.parse(readFileSync(seedFile, "utf8"));
  const count = countArg >= 0 ? parseInt(process.argv[countArg + 1], 10) : (seed.count ?? seed.totalAgents ?? 500);
  const mnemonic = seed.mnemonic;

  if (!mnemonic) {
    console.error("Seed file missing mnemonic field");
    process.exit(1);
  }

  log(`Recovering ${count} agents from seed: ${seedFile}`);
  log(`Sweep target: ${SWEEP_TARGET}`);
  log(`Dust threshold: $${Number(DUST_THRESHOLD) / 1e6}`);

  const txLog = `/tmp/sweep-from-seed-${Date.now()}.txt`;
  let swept = 0, skipped = 0, dust = 0, failed = 0;
  let totalAmount = 0n;

  for (let w = 0; w < count; w += TX_WAVE) {
    const waveSize = Math.min(TX_WAVE, count - w);
    const wave = Array.from({ length: waveSize }, (_, j) => {
      const keys = deriveKeys(mnemonic, w + j);
      return { index: w + j, pk: keys.evmPrivateKeyHex, eoa: privateKeyToAccount(keys.evmPrivateKeyHex).address };
    });

    await Promise.all(wave.map(async ({ index, pk, eoa }) => {
      try {
        const bal = await safeFetch(`${LIGHTHOUSE}/balance/${eoa}`);
        const saBalance = BigInt(bal?.balances?.sa ?? "0");

        if (saBalance === 0n) { skipped++; return; }
        if (saBalance < DUST_THRESHOLD) { dust++; return; }

        const account = privateKeyToAccount(pk as `0x${string}`);
        const amt = (Number(saBalance) / 1e6).toFixed(6);
        const prep = await safeFetch(`${LIGHTHOUSE}/send/prepare`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: eoa, to: SWEEP_TARGET, amount: amt }),
        });
        if (!prep?.ok) { failed++; return; }

        const sig = await account.signMessage({ message: { raw: prep.userOpHash as `0x${string}` } });
        const exec = await safeFetch(`${LIGHTHOUSE}/send/execute`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: prep.sessionId, signature: sig }),
        });

        if (exec?.ok) {
          swept++;
          totalAmount += saBalance;
          appendFileSync(txLog, `SWEEP #${index} ${eoa.slice(0, 10)}: ${exec.txHash} ($${amt})\n`);
        } else { failed++; }
      } catch { failed++; }
    }));

    const progress = Math.min(w + waveSize, count);
    log(`  ${progress}/${count}: swept=${swept} dust=${dust} empty=${skipped} failed=${failed}`);
  }

  log(`\nDone.`);
  log(`  Swept: ${swept} ($${(Number(totalAmount) / 1e6).toFixed(4)})`);
  log(`  Dust skipped: ${dust} (below $${Number(DUST_THRESHOLD) / 1e6})`);
  log(`  Empty: ${skipped}`);
  log(`  Failed: ${failed}`);
  log(`  Tx log: ${txLog}`);
}

main().catch((e) => { log(`FATAL: ${e.message}`); process.exit(1); });
