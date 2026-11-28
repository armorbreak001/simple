/**
 * Keychain integration tests — runs against real OS keychain.
 *
 * These tests actually write to and read from the macOS Keychain
 * (or Linux secret-tool). They clean up after themselves.
 */
import { describe, it, expect, afterAll } from "vitest";
import { keychainAvailable, keychainBackend, keychainSave, keychainLoad, keychainDelete } from "./keychain.js";

const TEST_ACCOUNT = "simple-wallet-test-ci-" + Date.now();
const TEST_SECRET = "0xdeadbeef_test_secret_" + Date.now();

describe("keychain", () => {
  afterAll(() => {
    // Clean up test entry
    keychainDelete(TEST_ACCOUNT);
  });

  it("detects the platform backend", () => {
    const b = keychainBackend();
    console.log(`   Keychain backend: ${b}`);
    expect(["macos", "linux", "none"]).toContain(b);
  });

  it("keychainAvailable returns boolean", () => {
    expect(typeof keychainAvailable()).toBe("boolean");
    console.log(`   Keychain available: ${keychainAvailable()}`);
  });

  it("save + load round-trips correctly", () => {
    if (!keychainAvailable()) {
      console.log("   ⚠️  Skipping: keychain not available");
      return;
    }

    const saved = keychainSave(TEST_ACCOUNT, TEST_SECRET);
    expect(saved).toBe(true);

    const loaded = keychainLoad(TEST_ACCOUNT);
    expect(loaded).toBe(TEST_SECRET);
  });

  it("load returns null for missing entry", () => {
    if (!keychainAvailable()) return;
    const loaded = keychainLoad("simple-wallet-nonexistent-" + Date.now());
    expect(loaded).toBeNull();
  });

  it("delete removes the entry", () => {
    if (!keychainAvailable()) return;
    // Save something
    keychainSave(TEST_ACCOUNT, TEST_SECRET);
    expect(keychainLoad(TEST_ACCOUNT)).toBe(TEST_SECRET);

    // Delete it
    const deleted = keychainDelete(TEST_ACCOUNT);
    expect(deleted).toBe(true);

    // Should be gone
    expect(keychainLoad(TEST_ACCOUNT)).toBeNull();
  });

  it("save overwrites existing entry (-U flag)", () => {
    if (!keychainAvailable()) return;
    keychainSave(TEST_ACCOUNT, "first-value");
    expect(keychainLoad(TEST_ACCOUNT)).toBe("first-value");

    keychainSave(TEST_ACCOUNT, "second-value");
    expect(keychainLoad(TEST_ACCOUNT)).toBe("second-value");
  });
});
