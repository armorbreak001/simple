import { privateKeyToAccount } from "viem/accounts";

const KEY = process.env.AGENT_KEY!;
const LIGHTHOUSE = "https://api.superdupersimple.com";

async function main() {
  const account = privateKeyToAccount(KEY as `0x${string}`);
  console.log("Agent EOA:", account.address);

  // Step 1: Prepare send to @lighthouse
  console.log("\n→ Sending $10 to @lighthouse (pool refill)...");
  const prepRes = await fetch(LIGHTHOUSE + "/send/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: account.address, to: "0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1", amount: "10.00" }),
  });
  const prep = (await prepRes.json()) as any;
  if (!prep.ok) {
    console.error("Prepare failed:", JSON.stringify(prep));
    process.exit(1);
  }
  console.log("  Session:", prep.sessionId);
  console.log("  To:", prep.to, "→", prep.resolvedTo ?? "");

  // Step 2: Sign
  const signature = await account.signMessage({
    message: { raw: prep.userOpHash as `0x${string}` },
  });
  console.log("  Signed:", signature.slice(0, 20) + "...");

  // Step 3: Execute
  const execRes = await fetch(LIGHTHOUSE + "/send/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: prep.sessionId, signature }),
  });
  const exec = (await execRes.json()) as any;
  console.log("  Execute:", exec.ok ? "✅" : "❌", JSON.stringify(exec));

  // Check balances
  console.log("\n→ Checking balances...");
  const myBal = await fetch(`${LIGHTHOUSE}/balance/${account.address}`).then((r) => r.json()) as any;
  console.log("  My balance:", myBal.displayTotal);

  const health = await fetch(`${LIGHTHOUSE}/health`).then((r) => r.json()) as any;
  console.log("  Pool balance:", health.balanceUsd, `(${health.dripsRemaining} drips)`);
}

main().catch(console.error);
