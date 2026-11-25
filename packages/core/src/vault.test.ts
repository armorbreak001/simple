import { describe, it, expect } from "vitest";
import {
  createMnemonic,
  isValidMnemonic,
  deriveKeys,
  zeroKeys,
  encryptVault,
  decryptVault,
  decryptVaultWithKey,
} from "./vault";

describe("vault", () => {
  it("generates a valid 12-word mnemonic", () => {
    const m = createMnemonic();
    const words = m.split(" ");
    expect(words).toHaveLength(12);
    expect(isValidMnemonic(m)).toBe(true);
  });

  it("rejects an invalid mnemonic", () => {
    expect(isValidMnemonic("not a valid mnemonic at all nope")).toBe(false);
  });

  it("derives EVM key as Uint8Array and hex accessor", () => {
    const m = createMnemonic();
    const keys = deriveKeys(m);
    expect(keys.evmPrivateKey).toBeInstanceOf(Uint8Array);
    expect(keys.evmPrivateKey).toHaveLength(32);
    expect(keys.evmPrivateKeyHex).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("same mnemonic → same key (deterministic)", () => {
    const m = createMnemonic();
    const k1 = deriveKeys(m);
    const k2 = deriveKeys(m);
    expect(k1.evmPrivateKeyHex).toBe(k2.evmPrivateKeyHex);
  });

  it("different mnemonics → different keys", () => {
    const k1 = deriveKeys(createMnemonic());
    const k2 = deriveKeys(createMnemonic());
    expect(k1.evmPrivateKeyHex).not.toBe(k2.evmPrivateKeyHex);
  });

  it("account index 0 matches legacy path", () => {
    const m = createMnemonic();
    const k0 = deriveKeys(m, 0);
    const kDefault = deriveKeys(m);
    expect(k0.evmPrivateKeyHex).toBe(kDefault.evmPrivateKeyHex);
  });

  it("account index 1 differs from index 0", () => {
    const m = createMnemonic();
    const k0 = deriveKeys(m, 0);
    const k1 = deriveKeys(m, 1);
    expect(k0.evmPrivateKeyHex).not.toBe(k1.evmPrivateKeyHex);
  });

  it("zeroKeys overwrites buffers in place", () => {
    const m = createMnemonic();
    const keys = deriveKeys(m);
    const originalHex = keys.evmPrivateKeyHex;
    expect(keys.evmPrivateKey.some((b) => b !== 0)).toBe(true);

    zeroKeys(keys);

    expect(keys.evmPrivateKey.every((b) => b === 0)).toBe(true);
    // The hex string is immutable and cannot be zeroed
    expect(originalHex).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("multi-account derivation produces distinct deterministic keys", () => {
    const m = createMnemonic();
    const k0 = deriveKeys(m, 0);
    const k1 = deriveKeys(m, 1);
    const k2 = deriveKeys(m, 2);

    // All derived keys should be non-zero and distinct
    expect(k0.evmPrivateKey.some((b) => b !== 0)).toBe(true);
    expect(k1.evmPrivateKey.some((b) => b !== 0)).toBe(true);
    expect(k2.evmPrivateKey.some((b) => b !== 0)).toBe(true);
    expect(k0.evmPrivateKeyHex).not.toBe(k1.evmPrivateKeyHex);
    expect(k1.evmPrivateKeyHex).not.toBe(k2.evmPrivateKeyHex);

    // Keys should still be deterministic
    const k0b = deriveKeys(m, 0);
    expect(k0b.evmPrivateKeyHex).toBe(k0.evmPrivateKeyHex);
  });

  it("encrypt → decrypt round trip with password", async () => {
    const mnemonic = createMnemonic();
    const password = "test-password-123";

    const { vault, aesKeyExported } = await encryptVault(mnemonic, password);
    expect(vault.ct).toBeTruthy();
    expect(vault.iv).toBeTruthy();
    expect(vault.salt).toBeTruthy();
    expect(vault.iterations).toBe(600_000);

    const result = await decryptVault(vault, password);
    expect(result.mnemonic).toBe(mnemonic);

    const fast = await decryptVaultWithKey(vault, aesKeyExported);
    expect(fast).toBe(mnemonic);
  });

  it("wrong password throws", async () => {
    const mnemonic = createMnemonic();
    const { vault } = await encryptVault(mnemonic, "correct");
    await expect(decryptVault(vault, "wrong")).rejects.toThrow();
  });

  it("full flow: create → encrypt → derive keys → verify addresses match", async () => {
    const mnemonic = createMnemonic();
    const password = "pw123456";
    const keysBefore = deriveKeys(mnemonic);

    const { vault, aesKeyExported } = await encryptVault(mnemonic, password);

    const recovered = await decryptVaultWithKey(vault, aesKeyExported);
    const keysAfter = deriveKeys(recovered);

    expect(keysAfter.evmPrivateKeyHex).toBe(keysBefore.evmPrivateKeyHex);
  });
});
