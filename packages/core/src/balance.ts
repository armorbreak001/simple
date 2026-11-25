/**
 * Balance: SBC on the Radius SimpleAccount only.
 *
 * The displayed balance is one number — settled SBC on Radius.
 * Deposits on Base, Solana, or the EOA are auto-settled in the background.
 * Until settlement completes they are NOT counted in the display balance.
 * rUSD (native) is excluded — the Turnstile is one-way with no reverse path.
 */
import { createPublicClient, erc20Abi, formatUnits, http, type Hex } from "viem";
import { base } from "viem/chains";
import { CHAINS } from "./chains";

const radiusClient = createPublicClient({
  chain: CHAINS.radius.chain,
  transport: http(),
});

const baseClient = createPublicClient({
  chain: base,
  transport: http("https://mainnet.base.org"),
});

/** Read SBC ERC-20 balance (6 decimals) on Radius */
export async function getSbcBalance(address: Hex): Promise<bigint> {
  return radiusClient.readContract({
    address: CHAINS.radius.sbc.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
  });
}

/** Read stablecoin balances on Base (USDC + SBC), normalized to 6 dec */
export async function getBaseStableBalance(address: Hex): Promise<bigint> {
  const [usdc, sbc] = await Promise.all([
    baseClient.readContract({
      address: CHAINS.base.usdc.address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [address],
    }),
    baseClient.readContract({
      address: CHAINS.base.sbc.address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [address],
    }),
  ]);
  const sbcAs6 = sbc / 10n ** 12n; // 18 dec → 6 dec
  return usdc + sbcAs6;
}

/** The display balance: only settled SBC on the Radius SimpleAccount */
export async function getSettledBalance(radiusAddress: Hex): Promise<bigint> {
  return getSbcBalance(radiusAddress);
}

/** Format a 6-decimal balance as a USD display string like "2.81" */
export function formatUsd(raw: bigint): string {
  const str = formatUnits(raw, 6);
  const [whole, frac = ""] = str.split(".");
  return `${whole}.${(frac + "00").slice(0, 2)}`;
}

/** Fetch and format the display balance — SBC on Radius SA only */
export async function getDisplayBalance(radiusAddress: Hex): Promise<string> {
  const raw = await getSettledBalance(radiusAddress);
  return formatUsd(raw);
}
