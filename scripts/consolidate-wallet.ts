import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";

async function main() {
  const storePath = process.argv[2] || "/tmp/simple-live-test-1";
  const wallet = JSON.parse(readFileSync(`${storePath}/wallet.json`, "utf8"));
  const pk = wallet.privateKey || wallet.key;
  const account = privateKeyToAccount(pk as `0x${string}`);
  console.log("EOA:", account.address);

  // Step 1: Prepare
  const prep: any = await fetch(`${LIGHTHOUSE}/consolidate/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: account.address }),
  }).then(r => r.json());

  if (!prep.ok) { console.log("Prepare:", JSON.stringify(prep)); return; }
  console.log("Prepare OK, session:", prep.sessionId, "amount:", prep.amount);

  // Step 2: Sign EIP-712
  const signature = await account.signTypedData({
    domain: prep.typedData.domain,
    types: prep.typedData.types,
    primaryType: prep.typedData.primaryType,
    message: prep.typedData.message,
  });
  console.log("EIP-712 sig:", signature.slice(0, 20) + "...");

  // Step 3: Execute (get UserOp hash)
  const exec: any = await fetch(`${LIGHTHOUSE}/consolidate/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: prep.sessionId, signature }),
  }).then(r => r.json());

  if (!exec.ok) { console.log("Execute:", JSON.stringify(exec)); return; }
  console.log("Execute OK, execSession:", exec.execSessionId);

  // Step 4: Sign UserOp hash
  const userOpSig = await account.signMessage({ message: { raw: exec.userOpHash } });
  console.log("UserOp sig:", userOpSig.slice(0, 20) + "...");

  // Step 5: Submit
  const submit: any = await fetch(`${LIGHTHOUSE}/consolidate/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ execSessionId: exec.execSessionId, signature: userOpSig }),
  }).then(r => r.json());

  console.log("Submit:", JSON.stringify(submit, null, 2));

  // Check balance after
  const bal: any = await fetch(`${LIGHTHOUSE}/balance/${account.address}`).then(r => r.json());
  console.log("Balance after:", bal.displayTotal);
}

main().catch(console.error);
