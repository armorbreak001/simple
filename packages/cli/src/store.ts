/**
 * Wallet persistence for the CLI.
 *
 * Default store: ~/.simple/
 * Override: SIMPLE_STORE env var or --store flag
 *
 * Files:
 *   wallet.json       — credentials (private key + addresses), mode 0600
 *   address.txt       — public addresses only (safe to share/log)
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentCredentials } from "@simple/agent";

const DEFAULT_STORE = join(homedir(), ".simple");

/** Resolve the store path from --store flag, env var, or default */
export function resolveStore(args: string[]): string {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--store" && args[i + 1]) return args[i + 1];
  }
  return process.env.SIMPLE_STORE || DEFAULT_STORE;
}

/** Save credentials to store. Private key file gets 0600 permissions. */
export function saveCredentials(storePath: string, creds: AgentCredentials): void {
  mkdirSync(storePath, { recursive: true });

  const walletPath = join(storePath, "wallet.json");
  writeFileSync(walletPath, JSON.stringify(creds, null, 2), { mode: 0o600 });
  chmodSync(walletPath, 0o600);

  const addressPath = join(storePath, "address.txt");
  writeFileSync(
    addressPath,
    [
      `eoa=${creds.eoa}`,
      `smartAccount=${creds.smartAccount}`,
      `chain=${creds.chain.id}`,
    ].join("\n") + "\n",
  );
}

/** Load credentials from store. Returns null if no wallet exists. */
export function loadCredentials(storePath: string): AgentCredentials | null {
  const walletPath = join(storePath, "wallet.json");
  if (!existsSync(walletPath)) return null;
  return JSON.parse(readFileSync(walletPath, "utf-8")) as AgentCredentials;
}

/** Check if a wallet exists (without loading the private key). */
export function walletExists(storePath: string): { eoa: string; smartAccount: string } | null {
  const addressPath = join(storePath, "address.txt");
  if (!existsSync(addressPath)) return null;

  const lines = readFileSync(addressPath, "utf-8").split("\n");
  const map: Record<string, string> = {};
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq > 0) map[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }

  if (!map.eoa || !map.smartAccount) return null;
  return { eoa: map.eoa, smartAccount: map.smartAccount };
}
