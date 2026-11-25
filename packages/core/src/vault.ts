/**
 * Vault: BIP-39 mnemonic generation, HD key derivation, AES-256-GCM encryption.
 *
 * The vault ciphertext lives in chrome.storage.local.
 * The derived AES key lives in chrome.storage.session (memory-only, cleared on browser exit).
 * The plaintext mnemonic and private keys exist only during creation and unlock — zeroed after use.
 *
 * Key material is stored as Uint8Array so callers can zero it in place after use.
 */
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { HDKey } from "@scure/bip32";
import { bytesToHex, type Hex } from "viem";

// ── BIP-44 path helpers ──
function evmPath(accountIndex: number): string {
  return `m/44'/60'/${accountIndex}'/0/0`;
}

export interface VaultCiphertext {
  /** base64-encoded AES-256-GCM ciphertext of the mnemonic */
  ct: string;
  /** base64-encoded 12-byte IV */
  iv: string;
  /** base64-encoded 16-byte salt for PBKDF2 */
  salt: string;
  /** PBKDF2 iteration count */
  iterations: number;
  /** creation timestamp */
  created: number;
}

export interface DerivedKeys {
  /** EVM private key as raw 32 bytes — zero after use */
  evmPrivateKey: Uint8Array;
  /** Convenience hex accessor for viem (creates a short-lived string) */
  evmPrivateKeyHex: Hex;
}

/** Overwrite all key buffers in place. Call in `finally` blocks. */
export function zeroKeys(keys: DerivedKeys): void {
  keys.evmPrivateKey.fill(0);
  // The hex string cannot be zeroed (JS string immutability), but the
  // Uint8Array source is what persists in memory; the hex copy is short-lived.
}

// ── Helpers ──

const PBKDF2_ITERATIONS = 600_000; // OWASP recommended minimum for SHA-256

function base64Encode(buf: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
  return btoa(binary);
}

function base64Decode(s: string): Uint8Array {
  const binary = atob(s);
  const buf = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) buf[i] = binary.charCodeAt(i);
  return buf;
}

async function deriveAesKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt.buffer as ArrayBuffer, iterations, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    true, // exportable so we can store in session
    ["encrypt", "decrypt"],
  );
}

// ── Public API ──

/** Generate a fresh 12-word BIP-39 mnemonic */
export function createMnemonic(): string {
  return generateMnemonic(wordlist, 128); // 128 bits = 12 words
}

/** Validate a mnemonic string */
export function isValidMnemonic(mnemonic: string): boolean {
  return validateMnemonic(mnemonic, wordlist);
}

/**
 * Derive EVM keys from a mnemonic (synchronous, no network).
 * @param accountIndex BIP-44 account index (default 0 — preserves existing addresses)
 */
export function deriveKeys(mnemonic: string, accountIndex = 0): DerivedKeys {
  const seed = mnemonicToSeedSync(mnemonic);

  // EVM: secp256k1 via standard BIP-32
  const hd = HDKey.fromMasterSeed(seed);
  const evmChild = hd.derive(evmPath(accountIndex));
  if (!evmChild.privateKey) throw new Error("EVM HD derivation produced no private key");

  // Copy the raw bytes so we own the buffer and can zero the HD node
  const evmPrivateKey = new Uint8Array(evmChild.privateKey);
  const evmPrivateKeyHex = bytesToHex(evmPrivateKey);

  // Zero HD node internals
  if (evmChild.privateKey instanceof Uint8Array) evmChild.privateKey.fill(0);

  // Zero the seed buffer
  seed.fill(0);

  return { evmPrivateKey, evmPrivateKeyHex };
}

/**
 * Encrypt a mnemonic with a password. Returns the vault ciphertext
 * and the derived AES key (to store in session storage).
 */
export async function encryptVault(
  mnemonic: string,
  password: string,
): Promise<{ vault: VaultCiphertext; aesKeyExported: JsonWebKey }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = PBKDF2_ITERATIONS;

  const aesKey = await deriveAesKey(password, salt, iterations);
  const enc = new TextEncoder();
  const plaintext = enc.encode(mnemonic);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv.buffer as ArrayBuffer }, aesKey, plaintext.buffer as ArrayBuffer),
  );

  const aesKeyExported = await crypto.subtle.exportKey("jwk", aesKey);

  return {
    vault: {
      ct: base64Encode(ct),
      iv: base64Encode(iv),
      salt: base64Encode(salt),
      iterations,
      created: Date.now(),
    },
    aesKeyExported,
  };
}

/**
 * Decrypt the vault with a password. Returns the mnemonic.
 * Also returns the AES key for session caching.
 */
export async function decryptVault(
  vault: VaultCiphertext,
  password: string,
): Promise<{ mnemonic: string; aesKeyExported: JsonWebKey }> {
  const salt = base64Decode(vault.salt);
  const iv = base64Decode(vault.iv);
  const ct = base64Decode(vault.ct);

  const aesKey = await deriveAesKey(password, salt, vault.iterations);
  const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv.buffer as ArrayBuffer }, aesKey, ct.buffer as ArrayBuffer);
  const mnemonic = new TextDecoder().decode(plainBuf);

  if (!isValidMnemonic(mnemonic)) {
    throw new Error("Wrong password or corrupted vault");
  }

  const aesKeyExported = await crypto.subtle.exportKey("jwk", aesKey);
  return { mnemonic, aesKeyExported };
}

/**
 * Decrypt the vault using a previously-exported AES key (from session storage).
 * This is the fast unlock path — no PBKDF2 needed.
 */
export async function decryptVaultWithKey(
  vault: VaultCiphertext,
  aesKeyJwk: JsonWebKey,
): Promise<string> {
  const iv = base64Decode(vault.iv);
  const ct = base64Decode(vault.ct);

  const aesKey = await crypto.subtle.importKey(
    "jwk",
    aesKeyJwk,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv.buffer as ArrayBuffer }, aesKey, ct.buffer as ArrayBuffer);
  return new TextDecoder().decode(plainBuf);
}
