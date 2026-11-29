// Generate N agent wallets and save to file
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { writeFileSync } from "fs";

const N = parseInt(process.argv[2] ?? "100", 10);
const out = process.argv[3] ?? "/tmp/swarm-agents.json";

const agents = Array.from({ length: N }, (_, i) => {
  const pk = generatePrivateKey();
  const acct = privateKeyToAccount(pk);
  return { index: i, eoa: acct.address, privateKey: pk };
});

writeFileSync(out, JSON.stringify(agents));
console.log(`Generated ${N} agents → ${out}`);
