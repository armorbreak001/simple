/**
 * simple sweep
 *
 * Consolidate EOA balance → SA using the lighthouse 3-step flow.
 */
import { LIGHTHOUSE_URL } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { resolveStore, loadCredentials } from "../store.js";
import type { Hex } from "viem";

export async function sweep(args: string[]): Promise<void> {
  const store = resolveStore(args);
  const creds = loadCredentials(store)!;
  if (!creds) {
    console.error("No wallet found. Run 'simple onboard' first.");
    process.exit(1);
  }

  const account = privateKeyToAccount(creds.privateKey as Hex);

  console.log("🔄 Sweeping EOA → SA...\n");

  // Step 1: Prepare
  console.log("   Step 1: Prepare...");
  const prepRes = await fetch(`${LIGHTHOUSE_URL}/consolidate/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: creds.eoa }),
  });
  const prep = (await prepRes.json()) as {
    ok: boolean;
    sessionId?: string;
    typedData?: unknown;
    reason?: string;
    hint?: string;
  };

  if (!prep.ok) {
    console.log(`⚠️  ${prep.reason ?? prep.hint ?? "Nothing to sweep"}`);
    return;
  }

  // Step 2: Sign typedData
  console.log("   Step 2: Sign EIP-712...");
  const typedSig = await account.signTypedData(prep.typedData as Parameters<typeof account.signTypedData>[0]);

  // Step 3: Execute
  console.log("   Step 3: Execute...");
  const execRes = await fetch(`${LIGHTHOUSE_URL}/consolidate/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: prep.sessionId, signature: typedSig }),
  });
  const exec = (await execRes.json()) as {
    ok: boolean;
    execSessionId?: string;
    userOpHash?: string;
    reason?: string;
  };

  if (!exec.ok) {
    console.error(`❌ Execute failed: ${exec.reason ?? "unknown"}`);
    process.exit(1);
  }

  // Step 4: Sign UserOp hash
  console.log("   Step 4: Sign UserOp...");
  const userOpSig = await account.signMessage({
    message: { raw: exec.userOpHash as Hex },
  });

  // Step 5: Submit
  console.log("   Step 5: Submit...");
  const submitRes = await fetch(`${LIGHTHOUSE_URL}/consolidate/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ execSessionId: exec.execSessionId, signature: userOpSig }),
  });
  const submit = (await submitRes.json()) as {
    ok: boolean;
    txHash?: string;
    amount?: string;
    reason?: string;
  };

  if (submit.ok) {
    const amt = submit.amount
      ? `$${(Number(submit.amount) / 1e6).toFixed(4)}`
      : "";
    console.log(`\n✅ Swept${amt ? ` ${amt}` : ""} EOA → SA`);
    if (submit.txHash) console.log(`   Tx: ${submit.txHash}`);
  } else {
    console.error(`❌ Submit failed: ${submit.reason ?? "unknown"}`);
    process.exit(1);
  }
}
