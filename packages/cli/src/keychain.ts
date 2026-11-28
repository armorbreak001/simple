/**
 * OS keychain integration for the Simple CLI.
 *
 * Stores the private key in the OS keychain instead of a plaintext file.
 * Public addresses still live in address.txt (not sensitive).
 *
 * Supported backends:
 *   macOS  — /usr/bin/security (Keychain Access)
 *   Linux  — secret-tool (libsecret, GNOME Keyring / KDE Wallet)
 *
 * Falls back to file-based storage if the keychain is unavailable.
 * Use --store-file to force file-based storage (CI, headless, containers).
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";

const SERVICE = "simple-wallet";

type Backend = "macos" | "linux" | "none";

function detectBackend(): Backend {
  const os = platform();
  if (os === "darwin") {
    try {
      execFileSync("/usr/bin/security", ["help"], { stdio: "pipe" });
      return "macos";
    } catch {
      return "none";
    }
  }
  if (os === "linux") {
    try {
      execFileSync("which", ["secret-tool"], { stdio: "pipe" });
      return "linux";
    } catch {
      return "none";
    }
  }
  return "none";
}

let _backend: Backend | undefined;
function backend(): Backend {
  if (_backend === undefined) _backend = detectBackend();
  return _backend;
}

/** Whether OS keychain is available on this system */
export function keychainAvailable(): boolean {
  return backend() !== "none";
}

/** Which keychain backend is active */
export function keychainBackend(): string {
  return backend();
}

/**
 * Save a secret to the OS keychain.
 * @param account - Unique identifier (e.g. the store path or "default")
 * @param secret  - The private key hex string
 */
export function keychainSave(account: string, secret: string): boolean {
  const b = backend();
  try {
    if (b === "macos") {
      // -U updates if exists, -s = service, -a = account, -w = password
      execFileSync("/usr/bin/security", [
        "add-generic-password",
        "-s", SERVICE,
        "-a", account,
        "-w", secret,
        "-U",
      ], { stdio: "pipe" });
      return true;
    }
    if (b === "linux") {
      // secret-tool reads the secret from stdin
      execFileSync("secret-tool", [
        "store",
        "--label", `Simple Wallet (${account})`,
        "service", SERVICE,
        "account", account,
      ], { input: secret, stdio: ["pipe", "pipe", "pipe"] });
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Load a secret from the OS keychain.
 * @returns The secret string, or null if not found
 */
export function keychainLoad(account: string): string | null {
  const b = backend();
  try {
    if (b === "macos") {
      const result = execFileSync("/usr/bin/security", [
        "find-generic-password",
        "-s", SERVICE,
        "-a", account,
        "-w",
      ], { stdio: ["pipe", "pipe", "pipe"], encoding: "utf-8" });
      return result.trim() || null;
    }
    if (b === "linux") {
      const result = execFileSync("secret-tool", [
        "lookup",
        "service", SERVICE,
        "account", account,
      ], { stdio: ["pipe", "pipe", "pipe"], encoding: "utf-8" });
      return result.trim() || null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Delete a secret from the OS keychain.
 */
export function keychainDelete(account: string): boolean {
  const b = backend();
  try {
    if (b === "macos") {
      execFileSync("/usr/bin/security", [
        "delete-generic-password",
        "-s", SERVICE,
        "-a", account,
      ], { stdio: "pipe" });
      return true;
    }
    if (b === "linux") {
      execFileSync("secret-tool", [
        "clear",
        "service", SERVICE,
        "account", account,
      ], { stdio: "pipe" });
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
