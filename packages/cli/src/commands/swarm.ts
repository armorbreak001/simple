/**
 * simple swarm spawn <n> --each <amount> [--json]
 * simple swarm drain [--json]
 * simple swarm list [--json]
 *
 * Manage a swarm of child agent wallets from a parent wallet.
 * Children are stored in <store>/children/ as individual JSON files.
 */
import { parseArgs } from "node:util";
import { generateWallet, LIGHTHOUSE_URL, type AgentCredentials } from "@s-i-m-p-l-e/agent";
import { resolveStore, loadCredentials, saveCredentials } from "../store.js";
import { fail, succeed } from "../output.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, chmodSync } from "node:fs";
import { join } from "node:path";

function childDir(store: string): string {
  return join(store, "children");
}

function saveChild(store: string, creds: AgentCredentials, index: number): void {
  const dir = childDir(store);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `child-${index}.json`);
  writeFileSync(path, JSON.stringify(creds, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
}

function loadChildren(store: string): AgentCredentials[] {
  const dir = childDir(store);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf-8")) as AgentCredentials);
}

export async function swarm(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple swarm spawn <n> --each <amount>  Generate + fund n child agents
  simple swarm drain                      Sweep all children → parent
  simple swarm list                       List children and balances

  OPTIONS
    --each <amount>  Dollar amount per child (spawn only)
    --store <path>   Override wallet store
    --json           Machine-readable JSON output
`);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      each: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;
  const store = (values.store as string | undefined) ?? resolveStore(args);
  const subcommand = positionals[0];

  if (!subcommand || subcommand === "help") {
    if (json) fail(json, "Usage: simple swarm <spawn|drain|list>");
    console.log(`
  simple swarm spawn <n> --each <amount>   Generate n child wallets, batch-fund them
  simple swarm drain                       Sweep all children back to parent
  simple swarm list                        List child wallets and balances
`);
    return;
  }

  if (subcommand === "spawn") return spawnChildren(positionals, values, store, json);
  if (subcommand === "drain") return drainChildren(store, json);
  if (subcommand === "list") return listChildren(store, json);

  fail(json, `Unknown swarm subcommand: ${subcommand}`);
}

async function spawnChildren(
  positionals: string[],
  values: Record<string, unknown>,
  store: string,
  json: boolean,
): Promise<void> {
  const parent = loadCredentials(store);
  if (!parent) fail(json, "No parent wallet. Run 'simple onboard' first.");

  const count = parseInt(positionals[1] ?? "0", 10);
  const each = values.each as string | undefined;

  if (!count || count < 1 || count > 50) fail(json, "Usage: simple swarm spawn <n> --each <amount> (1-50)");
  if (!each) fail(json, "Missing --each <amount> (dollars per child)");

  if (!json) console.log(`🐝 Spawning ${count} children, $${each} each\n`);

  // Generate children
  const children: AgentCredentials[] = [];
  const existingChildren = loadChildren(store);
  const startIdx = existingChildren.length;

  if (!json) console.log(`   Generating ${count} wallets...`);
  for (let i = 0; i < count; i++) {
    const child = await generateWallet();
    children.push(child);
    saveChild(store, child, startIdx + i);
  }

  if (!json) console.log(`   ✅ ${count} wallets generated`);

  // Register all children
  if (!json) console.log(`\n   Registering...`);
  let registered = 0;
  for (const child of children) {
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/agent/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: child.eoa }),
      });
      const body = (await res.json()) as { ok: boolean };
      if (body.ok) registered++;
    } catch { /* continue */ }
  }
  if (!json) console.log(`   ✅ ${registered}/${count} registered`);

  // Batch fund via /fund/batch/self (signed)
  if (!json) console.log(`\n   Batch funding from parent SA...`);
  const recipients = children.map((c) => ({ address: c.eoa, amount: each! }));

  const { privateKeyToAccount } = await import("viem/accounts");
  const parentAccount = privateKeyToAccount(parent!.privateKey);
  const recipientAddrs = recipients.map(r => r.address).join(",");
  const fundMessage = `Simple: Fund batch\nFrom: ${parent!.eoa.toLowerCase()}\nRecipients: ${recipientAddrs}`;
  const fundSignature = await parentAccount.signMessage({ message: fundMessage });

  const fundRes = await fetch(`${LIGHTHOUSE_URL}/fund/batch/self`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: parent!.eoa, recipients, signature: fundSignature }),
  });
  const fundBody = (await fundRes.json()) as {
    ok: boolean; funded?: number; total?: number;
    results?: { address: string; ok: boolean; amount: string }[];
    reason?: string;
  };

  const funded = fundBody.funded ?? 0;

  if (!json) {
    if (fundBody.ok) {
      console.log(`   ✅ Funded ${funded}/${count}`);
    } else {
      console.log(`   ⚠️  Funding: ${fundBody.reason ?? "partial failure"}`);
    }
  }

  // Report actual outcome — don't claim success if nobody was funded (#57)
  const allOk = funded === count;
  const result = {
    spawned: count,
    registered,
    funded,
    children: children.map((c) => ({ eoa: c.eoa, smartAccount: c.smartAccount })),
    ...(fundBody.reason ? { fundingError: fundBody.reason } : {}),
  };

  if (funded === 0 && count > 0) {
    // This is a failure — wallets were created but nobody got money
    if (json) {
      console.log(JSON.stringify({ ok: false, ...result }));
    } else {
      console.error(`\n❌ Swarm: ${count} wallets created but 0 funded!`);
      console.error(`   Reason: ${fundBody.reason ?? "unknown — check parent balance"}`);
      console.error(`   Children stored in ${childDir(store)}/ (unfunded)`);
    }
    process.exit(1);
  }

  succeed(json, result);

  if (!json) {
    if (allOk) {
      console.log(`\n🐝 Swarm: ${count} spawned, ${registered} registered, ${funded} funded`);
    } else {
      console.log(`\n⚠️  Swarm: ${count} spawned, ${registered} registered, ${funded}/${count} funded`);
      if (fundBody.reason) console.log(`   Reason: ${fundBody.reason}`);
    }
    console.log(`   Children stored in ${childDir(store)}/`);
  }
}

async function drainChildren(store: string, json: boolean): Promise<void> {
  const parent = loadCredentials(store);
  if (!parent) fail(json, "No parent wallet. Run 'simple onboard' first.");

  const children = loadChildren(store);
  if (children.length === 0) {
    succeed(json, { drained: 0, children: [] });
    if (!json) console.log("🐝 No children to drain.");
    return;
  }

  if (!json) console.log(`🐝 Draining ${children.length} children → parent SA\n`);

  const results: { eoa: string; ok: boolean; amount?: string; error?: string }[] = [];

  for (const child of children) {
    try {
      // Check balance first
      const balRes = await fetch(`${LIGHTHOUSE_URL}/balance/${child.eoa}`);
      const bal = (await balRes.json()) as { ok: boolean; balances?: { sa: string; eoa: string } };
      const saBalance = Number(bal.balances?.sa ?? "0");
      const eoaBalance = Number(bal.balances?.eoa ?? "0");

      if (saBalance === 0 && eoaBalance === 0) {
        results.push({ eoa: child.eoa, ok: true, amount: "0" });
        if (!json) console.log(`   ${child.eoa.slice(0, 12)}... $0.00 (empty)`);
        continue;
      }

      // Send SA balance back to parent
      if (saBalance > 0) {
        const propRes = await fetch(`${LIGHTHOUSE_URL}/send/propose`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            from: child.eoa,
            to: parent!.smartAccount,
            amount: (saBalance / 1e6).toFixed(6),
            description: "Swarm drain to parent",
          }),
        });
        const prop = (await propRes.json()) as { ok: boolean; mode?: string; sessionId?: string; userOpHash?: string; reason?: string };

        if (prop.ok && prop.userOpHash) {
          const { privateKeyToAccount } = await import("viem/accounts");
          const account = privateKeyToAccount(child.privateKey);
          const sig = await account.signMessage({ message: { raw: prop.userOpHash as `0x${string}` } });

          const execRes = await fetch(`${LIGHTHOUSE_URL}/send/execute`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: prop.sessionId, signature: sig }),
          });
          const exec = (await execRes.json()) as { ok: boolean; txHash?: string };
          const amt = `$${(saBalance / 1e6).toFixed(4)}`;
          results.push({ eoa: child.eoa, ok: exec.ok, amount: saBalance.toString() });
          if (!json) console.log(`   ${child.eoa.slice(0, 12)}... ${amt} ${exec.ok ? "✅" : "❌"}`);
        } else {
          results.push({ eoa: child.eoa, ok: false, error: prop.reason ?? "propose failed" });
          if (!json) console.log(`   ${child.eoa.slice(0, 12)}... ❌ ${prop.reason ?? "propose failed"}`);
        }
      }
    } catch (e) {
      results.push({ eoa: child.eoa, ok: false, error: (e as Error).message.slice(0, 50) });
      if (!json) console.log(`   ${child.eoa.slice(0, 12)}... ❌ ${(e as Error).message.slice(0, 40)}`);
    }
  }

  const drained = results.filter((r) => r.ok).length;
  const totalAmount = results.reduce((s, r) => s + Number(r.amount ?? 0), 0);

  succeed(json, { drained, total: children.length, totalAmount, results });

  if (!json) {
    console.log(`\n🐝 Drained ${drained}/${children.length} children`);
    if (totalAmount > 0) console.log(`   Total: $${(totalAmount / 1e6).toFixed(4)}`);
  }
}

async function listChildren(store: string, json: boolean): Promise<void> {
  const children = loadChildren(store);

  if (children.length === 0) {
    succeed(json, { count: 0, children: [] });
    if (!json) console.log("🐝 No children. Run 'simple swarm spawn <n> --each <amt>'.");
    return;
  }

  if (!json) console.log(`🐝 ${children.length} children\n`);

  const childData: { eoa: string; smartAccount: string; balance?: string }[] = [];

  for (const child of children) {
    let balance = "?";
    try {
      const res = await fetch(`${LIGHTHOUSE_URL}/balance/${child.eoa}`);
      const b = (await res.json()) as { ok: boolean; displayTotal?: string };
      balance = b.displayTotal ?? "?";
    } catch { /* ignore */ }

    childData.push({ eoa: child.eoa, smartAccount: child.smartAccount, balance });
    if (!json) console.log(`   ${child.eoa.slice(0, 14)}... SA: ${child.smartAccount.slice(0, 14)}... ${balance}`);
  }

  succeed(json, { count: children.length, children: childData });
}
