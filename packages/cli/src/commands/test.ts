/**
 * simple test [--claim]
 *
 * Run the full agent lifecycle: onboard → balance → discover →
 * send → report. Reports results as a table.
 *
 * Bounty claiming is opt-in (--claim) to avoid draining bounties
 * during automated test runs.
 */
import { parseArgs } from "node:util";
import { LIGHTHOUSE_URL, DIRECTORY_URL } from "@simple/agent";
import { privateKeyToAccount } from "viem/accounts";
import { resolveStore, loadCredentials } from "../store.js";
import { onboard } from "./onboard.js";
import type { Hex } from "viem";

interface StepResult {
  step: number;
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export async function test(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      claim: { type: "boolean" },
    },
    allowPositionals: true,
    strict: false,
  });

  const store = (values.store as string | undefined) ?? resolveStore(args);
  const doClaim = !!values.claim;

  const results: StepResult[] = [];
  let creds = loadCredentials(store);

  console.log("🧪 Simple Agent Lifecycle Test\n");
  console.log("─".repeat(60));

  // Step 1: Onboard
  let t0 = Date.now();
  if (!creds) {
    console.log("\n1️⃣  Onboard — generating wallet...");
    await onboard(args);
    creds = loadCredentials(store);
    results.push({
      step: 1,
      name: "Onboard",
      ok: !!creds,
      detail: creds ? `EOA: ${creds.eoa.slice(0, 12)}...` : "failed",
      ms: Date.now() - t0,
    });
  } else {
    console.log("\n1️⃣  Onboard — wallet exists");
    results.push({ step: 1, name: "Onboard", ok: true, detail: `EOA: ${creds.eoa.slice(0, 12)}...`, ms: 0 });
  }

  if (!creds) {
    console.error("Cannot proceed without a wallet.");
    process.exit(1);
    return;
  }

  // Step 2: Balance
  t0 = Date.now();
  console.log("\n2️⃣  Balance...");
  try {
    const res = await fetch(`${LIGHTHOUSE_URL}/balance/${creds.eoa}`);
    const body = (await res.json()) as { ok: boolean; displayTotal?: string };
    console.log(`   ${body.displayTotal ?? "unknown"}`);
    results.push({ step: 2, name: "Balance", ok: body.ok, detail: body.displayTotal ?? "?", ms: Date.now() - t0 });
  } catch (e) {
    results.push({ step: 2, name: "Balance", ok: false, detail: (e as Error).message.slice(0, 40), ms: Date.now() - t0 });
  }

  // Step 3: Discover
  t0 = Date.now();
  console.log("\n3️⃣  Discover...");
  const discoveries: string[] = [];
  try {
    const [bountiesRes, peersRes, servicesRes, healthRes] = await Promise.all([
      fetch(`${LIGHTHOUSE_URL}/bounties`).then((r) => r.json()).catch(() => null),
      fetch(`${DIRECTORY_URL}/peers`).then((r) => r.json()).catch(() => null),
      fetch(`${DIRECTORY_URL}/services`).then((r) => r.json()).catch(() => null),
      fetch(`${LIGHTHOUSE_URL}/health`).then((r) => r.json()).catch(() => null),
    ]) as [
      { bounties: unknown[] } | null,
      { count: number } | null,
      { count: number } | null,
      { ok: boolean; balance: string } | null,
    ];

    if (bountiesRes?.bounties) discoveries.push(`${bountiesRes.bounties.length} bounties`);
    if (peersRes?.count != null) discoveries.push(`${peersRes.count} peers`);
    if (servicesRes?.count != null) discoveries.push(`${servicesRes.count} services`);
    if (healthRes?.balance) discoveries.push(`pool: $${(Number(healthRes.balance) / 1e6).toFixed(2)}`);

    console.log(`   Found: ${discoveries.join(", ")}`);
    results.push({ step: 3, name: "Discover", ok: discoveries.length > 0, detail: discoveries.join(", "), ms: Date.now() - t0 });
  } catch (e) {
    results.push({ step: 3, name: "Discover", ok: false, detail: (e as Error).message.slice(0, 40), ms: Date.now() - t0 });
  }

  // Step 4: Send ($0.001 to lighthouse funder — safe recipient)
  t0 = Date.now();
  console.log("\n4️⃣  Send $0.001...");
  let sendTx: string | null = null;
  try {
    const propRes = await fetch(`${LIGHTHOUSE_URL}/send/propose`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from: creds.eoa,
        to: "0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1",
        amount: "0.001",
        description: "CLI lifecycle test",
      }),
    });
    const prop = (await propRes.json()) as { ok: boolean; mode?: string; sessionId?: string; userOpHash?: string; reason?: string };

    if (prop.ok && prop.mode === "grant" && prop.userOpHash) {
      const account = privateKeyToAccount(creds.privateKey as Hex);
      const sig = await account.signMessage({ message: { raw: prop.userOpHash as Hex } });

      const execRes = await fetch(`${LIGHTHOUSE_URL}/send/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: prop.sessionId, signature: sig }),
      });
      const exec = (await execRes.json()) as { ok: boolean; txHash?: string };
      sendTx = exec.txHash ?? null;
      console.log(`   ${exec.ok ? "✅" : "❌"} ${sendTx?.slice(0, 18) ?? prop.reason ?? ""}`);
      results.push({ step: 4, name: "Send", ok: exec.ok, detail: sendTx?.slice(0, 18) ?? "no tx", ms: Date.now() - t0 });
    } else if (prop.mode === "approval") {
      console.log("   ⏳ Requires approval (no grant)");
      results.push({ step: 4, name: "Send", ok: false, detail: "needs approval", ms: Date.now() - t0 });
    } else {
      console.log(`   ❌ ${prop.reason ?? "propose failed"}`);
      results.push({ step: 4, name: "Send", ok: false, detail: prop.reason ?? "failed", ms: Date.now() - t0 });
    }
  } catch (e) {
    results.push({ step: 4, name: "Send", ok: false, detail: (e as Error).message.slice(0, 40), ms: Date.now() - t0 });
  }

  // Step 5: Bounty (opt-in with --claim, otherwise just list)
  t0 = Date.now();
  if (doClaim) {
    console.log("\n5️⃣  Claim bounty...");
    try {
      const listRes = await fetch(`${LIGHTHOUSE_URL}/bounties`);
      const list = (await listRes.json()) as { bounties: { id: string }[] };
      const bountyId = list.bounties?.[0]?.id;

      if (bountyId) {
        const claimRes = await fetch(`${LIGHTHOUSE_URL}/bounties/claim`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent: creds.eoa,
            bounty_id: bountyId,
            proof: { description: "CLI lifecycle test", send_tx: sendTx },
          }),
        });
        const claim = (await claimRes.json()) as { ok: boolean; reward?: string; reason?: string };
        const reward = claim.reward ? `$${(Number(claim.reward) / 1e6).toFixed(4)}` : "";
        console.log(`   ${claim.ok ? "✅" : "❌"} ${bountyId} ${reward} ${claim.reason ?? ""}`);
        results.push({ step: 5, name: "Bounty", ok: claim.ok, detail: `${bountyId} ${reward}`, ms: Date.now() - t0 });
      } else {
        console.log("   ⚠️  No bounties available");
        results.push({ step: 5, name: "Bounty", ok: false, detail: "none available", ms: Date.now() - t0 });
      }
    } catch (e) {
      results.push({ step: 5, name: "Bounty", ok: false, detail: (e as Error).message.slice(0, 40), ms: Date.now() - t0 });
    }
  } else {
    console.log("\n5️⃣  Bounty (skipped, use --claim to claim)");
    try {
      const listRes = await fetch(`${LIGHTHOUSE_URL}/bounties`);
      const list = (await listRes.json()) as { bounties: unknown[] };
      console.log(`   ${list.bounties?.length ?? 0} bounties available`);
      results.push({ step: 5, name: "Bounty", ok: true, detail: `${list.bounties?.length ?? 0} listed (no claim)`, ms: Date.now() - t0 });
    } catch (e) {
      results.push({ step: 5, name: "Bounty", ok: false, detail: (e as Error).message.slice(0, 40), ms: Date.now() - t0 });
    }
  }

  // Step 6: Report
  t0 = Date.now();
  console.log("\n6️⃣  Report...");
  try {
    const passed = results.filter((r) => r.ok).length;
    const total = results.length;
    const res = await fetch(`${LIGHTHOUSE_URL}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: creds.eoa,
        type: "metric",
        message: `CLI lifecycle test: ${passed}/${total} steps passed`,
        context: {
          source: "simple-cli-test",
          results: results.map((r) => ({ step: r.name, ok: r.ok, ms: r.ms })),
        },
      }),
    });
    const body = (await res.json()) as { ok: boolean; id?: string };
    console.log(`   ${body.ok ? "✅" : "❌"} ${body.id ?? ""}`);
    results.push({ step: 6, name: "Report", ok: body.ok, detail: body.id ?? "sent", ms: Date.now() - t0 });
  } catch (e) {
    results.push({ step: 6, name: "Report", ok: false, detail: (e as Error).message.slice(0, 40), ms: Date.now() - t0 });
  }

  // Summary table
  console.log("\n" + "─".repeat(60));
  console.log("RESULTS");
  console.log("─".repeat(60));
  console.log(
    `${"Step".padEnd(4)} ${"Action".padEnd(12)} ${"Status".padEnd(8)} ${"Time".padEnd(8)} Detail`,
  );
  console.log("─".repeat(60));
  for (const r of results) {
    console.log(
      `${String(r.step).padEnd(4)} ${r.name.padEnd(12)} ${(r.ok ? "✅" : "❌").padEnd(8)} ${(r.ms + "ms").padEnd(8)} ${r.detail}`,
    );
  }
  console.log("─".repeat(60));

  const passed = results.filter((r) => r.ok).length;
  const totalMs = results.reduce((s, r) => s + r.ms, 0);
  console.log(`\n${passed}/${results.length} passed in ${(totalMs / 1000).toFixed(1)}s`);

  if (passed < results.length) {
    process.exit(1);
  }
}

