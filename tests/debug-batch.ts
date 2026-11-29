import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "fs";

async function main() {
  const parent = JSON.parse(readFileSync("/tmp/simple-swarm-parent/wallet.json", "utf8"));
  console.log("Parent:", parent.eoa);

  // Check parent balance
  const bal = await fetch(`https://api.superdupersimple.com/balance/${parent.eoa}`);
  const balData = (await bal.json()) as any;
  console.log("Balance:", balData.displayTotal);

  // Generate 10 test children (one batch — CF Workers subrequest limit)
  const kids = Array.from({ length: 10 }, () => {
    const pk = generatePrivateKey();
    return privateKeyToAccount(pk);
  });
  console.log("Children:", kids.length);

  // Try batch prepare
  const res = await fetch("https://api.superdupersimple.com/send/batch/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: parent.eoa,
      recipients: kids.map((k) => ({ to: k.address, amount: "0.001" })),
    }),
  });
  console.log("Status:", res.status);
  const text = await res.text();
  console.log("Response:", text.slice(0, 1000));
}
main().catch(console.error);
