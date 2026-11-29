/**
 * fund-paymaster.ts — Bootstrap the paymaster deposit on Radius
 * 
 * Uses the admin EOA's native RUSD to call EntryPoint.depositTo(paymaster).
 * 
 * Usage:
 *   ADMIN_KEY=0x... npx tsx scripts/fund-paymaster.ts [amount_rusd]
 * 
 * If amount is omitted, deposits all RUSD minus gas cost.
 */
import { createWalletClient, createPublicClient, http, parseEther, formatEther, encodeFunctionData, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const ENTRYPOINT = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as const;
const PAYMASTER = "0xeAe0528eCfa059D96421268dc8FaeC7DcAf5b9F0" as const;

const radius = {
  id: 723487,
  name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: [RADIUS_RPC] } },
} as const;

const entryPointAbi = [
  {
    name: "depositTo",
    type: "function",
    stateMutability: "payable",
    inputs: [{ name: "account", type: "address" }],
    outputs: [],
  },
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

async function main() {
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey) {
    console.error("Usage: ADMIN_KEY=0x... npx tsx scripts/fund-paymaster.ts [amount_rusd]");
    console.error("\nThis deposits native RUSD from your admin EOA into the paymaster's");
    console.error("EntryPoint deposit, allowing UserOps to be sponsored again.");
    process.exit(1);
  }

  const account = privateKeyToAccount(adminKey as Hex);
  console.log(`Admin EOA: ${account.address}`);

  const publicClient = createPublicClient({ chain: radius, transport: http(RADIUS_RPC) });
  const walletClient = createWalletClient({ account, chain: radius, transport: http(RADIUS_RPC) });

  // Check current state
  const [rusdBalance, currentDeposit, gasPrice] = await Promise.all([
    // Use eth_getBalance (includes Turnstile SBC→RUSD conversion) not rad_getBalanceRaw
    publicClient.getBalance({ address: account.address }),
    publicClient.readContract({ address: ENTRYPOINT, abi: entryPointAbi, functionName: "balanceOf", args: [PAYMASTER] }),
    publicClient.getGasPrice(),
  ]);

  console.log(`\nCurrent state:`);
  console.log(`  Admin RUSD:        ${formatEther(rusdBalance)} RUSD`);
  console.log(`  Paymaster deposit: ${formatEther(currentDeposit)} RUSD`);
  console.log(`  Gas price:         ${gasPrice} wei`);

  // Calculate deposit amount
  const estimatedGas = 60_000n; // depositTo is simple
  const gasCost = estimatedGas * gasPrice;
  const maxDeposit = rusdBalance - gasCost * 2n; // 2x safety margin

  let depositAmount: bigint;
  const userAmount = process.argv[2];
  if (userAmount) {
    depositAmount = parseEther(userAmount);
    if (depositAmount > maxDeposit) {
      console.error(`\nAmount ${userAmount} RUSD exceeds available (max: ${formatEther(maxDeposit)} RUSD after gas)`);
      process.exit(1);
    }
  } else {
    depositAmount = maxDeposit;
  }

  if (depositAmount <= 0n) {
    console.error("\nInsufficient RUSD for deposit after gas. Need more native RUSD.");
    process.exit(1);
  }

  const newOps = depositAmount / (545_000n * gasPrice);
  console.log(`\nDepositing: ${formatEther(depositAmount)} RUSD`);
  console.log(`  → Enables ~${newOps} more UserOps`);
  console.log(`  → Gas cost: ~${formatEther(gasCost)} RUSD`);

  // Send depositTo transaction (Radius requires legacy tx — no EIP-1559)
  console.log(`\nSending depositTo(${PAYMASTER})...`);
  const hash = await walletClient.writeContract({
    address: ENTRYPOINT,
    abi: entryPointAbi,
    functionName: "depositTo",
    args: [PAYMASTER],
    value: depositAmount,
    gas: estimatedGas,
    gasPrice,
    type: "legacy" as any,
  });
  console.log(`  TX: ${hash}`);

  // Wait for receipt
  console.log("Waiting for confirmation...");
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 30_000 });
  console.log(`  Status: ${receipt.status}`);
  console.log(`  Gas used: ${receipt.gasUsed}`);

  // Verify new deposit
  const newDeposit = await publicClient.readContract({
    address: ENTRYPOINT,
    abi: entryPointAbi,
    functionName: "balanceOf",
    args: [PAYMASTER],
  });
  const addedOps = (newDeposit - currentDeposit) / (545_000n * gasPrice);
  console.log(`\n✅ Paymaster deposit: ${formatEther(currentDeposit)} → ${formatEther(newDeposit)} RUSD`);
  console.log(`   Added ~${addedOps} UserOp capacity`);
}

main().catch((e) => {
  console.error("Error:", e.message);
  process.exit(1);
});
