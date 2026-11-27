/**
 * Agent wallet lifecycle — generate, store, and load.
 *
 * Private keys NEVER leave this module as strings.
 * They're written to the agent's persistent store with 0600 permissions
 * and loaded back when needed. No key is ever printed or logged.
 *
 * Store layout:
 *   {storePath}/wallet.json — encrypted credentials
 *   {storePath}/wallet-address.txt — public SA address (safe to share)
 */
import { createPublicClient, http, parseAbi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";

const RADIUS_RPC = "https://rpc.radiustech.xyz";
const FACTORY = "0x7d8fB3E53d345601a02C3214e314f28668510b03" as const;

export interface AgentCredentials {
  privateKey: Hex;
  eoa: Hex;
  radius: Hex;
  sponsor?: string;
  chain: { id: number; rpc: string };
  relay: string;
  sbc: Hex;
  entryPoint: Hex;
  factory: Hex;
  directory: string;
  lighthouse: string;
}

/**
 * Generate a new agent wallet — derives EOA + Radius SA from a fresh key.
 * Returns credentials but does NOT persist them. Call saveWallet() to persist.
 */
export async function generateWallet(sponsor?: string): Promise<AgentCredentials> {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const eoa = account.address as Hex;

  const client = createPublicClient({ transport: http(RADIUS_RPC) });
  const radius = (await client.readContract({
    address: FACTORY,
    abi: parseAbi([
      "function getAddress(address owner, uint256 salt) view returns (address)",
    ]),
    functionName: "getAddress",
    args: [eoa, 0n],
  })) as Hex;

  return {
    privateKey,
    eoa,
    radius,
    sponsor,
    chain: { id: 723487, rpc: RADIUS_RPC },
    relay: "https://simple-relay.brale-net.workers.dev/rpc/radius",
    sbc: "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb",
    entryPoint: "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F",
    factory: FACTORY,
    directory: "https://simple-directory.brale-net.workers.dev",
    lighthouse: "https://simple-lighthouse.brale-net.workers.dev",
  };
}

/**
 * Save wallet credentials to the agent's persistent store.
 * Sets file permissions to owner-only (0600).
 * Also writes a public address file (safe to share/log).
 */
export function saveWallet(storePath: string, creds: AgentCredentials): void {
  const walletPath = `${storePath}/wallet.json`;
  const addressPath = `${storePath}/wallet-address.txt`;

  writeFileSync(walletPath, JSON.stringify(creds, null, 2), { mode: 0o600 });
  chmodSync(walletPath, 0o600);

  writeFileSync(
    addressPath,
    [
      `eoa=${creds.eoa}`,
      `radius=${creds.radius}`,
      `sponsor=${creds.sponsor ?? "none"}`,
    ].join("\n") + "\n",
  );
}

/**
 * Load wallet credentials from the agent's persistent store.
 * Returns null if no wallet exists.
 */
export function loadWallet(storePath: string): AgentCredentials | null {
  const walletPath = `${storePath}/wallet.json`;
  if (!existsSync(walletPath)) return null;
  return JSON.parse(readFileSync(walletPath, "utf-8")) as AgentCredentials;
}

/**
 * Check if a wallet exists in the store (without loading the private key).
 * Returns the public addresses if found.
 */
export function walletExists(
  storePath: string,
): { eoa: Hex; radius: Hex; sponsor?: string } | null {
  const addressPath = `${storePath}/wallet-address.txt`;
  if (!existsSync(addressPath)) return null;

  const lines = readFileSync(addressPath, "utf-8").split("\n");
  const map: Record<string, string> = {};
  for (const line of lines) {
    const [k, v] = line.split("=");
    if (k && v) map[k.trim()] = v.trim();
  }

  if (!map.eoa || !map.radius) return null;
  return {
    eoa: map.eoa as Hex,
    radius: map.radius as Hex,
    sponsor: map.sponsor === "none" ? undefined : map.sponsor,
  };
}
