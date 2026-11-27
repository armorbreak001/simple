/**
 * First real prepare → sign → execute through the lighthouse.
 * Uses viem (already in the monorepo) for signing.
 */
import { privateKeyToAccount } from "viem/accounts";
import { getUserOperationHash } from "viem/account-abstraction";

const LIGHTHOUSE = "https://simple-lighthouse.brale-net.workers.dev";

const privateKey = process.argv[2];
const to = process.argv[3];
const amount = process.argv[4];

if (!privateKey || !to || !amount) {
  console.error("Usage: node lighthouse-send.mjs <privateKey> <to> <amount>");
  process.exit(1);
}

const account = privateKeyToAccount(privateKey);
console.log(`\nSender EOA: ${account.address}`);
console.log(`Recipient:  ${to}`);
console.log(`Amount:     $${amount}\n`);

// Step 1: Prepare
console.log("── Step 1: Prepare ──");
const prepResp = await fetch(`${LIGHTHOUSE}/send/prepare`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ from: account.address, to, amount }),
});
const prep = await prepResp.json();
if (!prep.ok) {
  console.error("Prepare failed:", JSON.stringify(prep, null, 2));
  process.exit(1);
}

console.log(`Session:    ${prep.sessionId}`);
console.log(`UserOpHash: ${prep.userOpHash}`);
console.log(`Tx to:      ${prep.transaction.to}`);
console.log(`Tx amount:  ${prep.transaction.amount}`);
console.log(`Is contract:${prep.transaction.recipientIsContract}`);

// Step 2: Verify — recompute the hash from the returned userOp
console.log("\n── Step 2: Verify ──");
const returnedOp = prep.userOp;
// Convert hex strings back to BigInt for getUserOperationHash
const bigintOp = {};
for (const [k, v] of Object.entries(returnedOp)) {
  if (typeof v === "string" && v.startsWith("0x") && k !== "sender" && k !== "callData" && k !== "signature" && k !== "factory" && k !== "factoryData" && k !== "paymaster" && k !== "paymasterData") {
    bigintOp[k] = BigInt(v);
  } else {
    bigintOp[k] = v;
  }
}

const recomputedHash = getUserOperationHash({
  userOperation: bigintOp,
  entryPointAddress: prep.transaction.entryPoint,
  entryPointVersion: "0.7",
  chainId: 723487,
});

const hashMatch = recomputedHash === prep.userOpHash;
console.log(`Recomputed: ${recomputedHash}`);
console.log(`Match:      ${hashMatch ? "✅ YES" : "❌ NO — REFUSING TO SIGN"}`);

if (!hashMatch) {
  console.error("Hash mismatch — aborting.");
  process.exit(1);
}

// Step 3: Sign
console.log("\n── Step 3: Sign ──");
const signature = await account.signMessage({
  message: { raw: prep.userOpHash },
});
console.log(`Signature:  ${signature.slice(0, 20)}...${signature.slice(-8)}`);

// Step 4: Execute
console.log("\n── Step 4: Execute ──");
const execResp = await fetch(`${LIGHTHOUSE}/send/execute`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sessionId: prep.sessionId, signature }),
});
const exec = await execResp.json();

if (exec.ok) {
  console.log(`\n✅ Transaction confirmed!`);
  console.log(`TxHash:   ${exec.txHash}`);
  console.log(`Explorer: ${exec.explorer}`);
} else {
  console.error(`\n❌ Execute failed:`, JSON.stringify(exec, null, 2));
}
