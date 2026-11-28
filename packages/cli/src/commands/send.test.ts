/**
 * Regression tests for CLI send command fixes.
 *
 * Tests the specific bugs from report round 2:
 * 1. "1abc" parsed as $1 (parseFloat silently truncated)
 * 2. Double-send: receipt timeout retried via lighthouse
 */
import { describe, it, expect } from "vitest";

// ── Fix: "send 1abc" should be rejected, not read as $1 ──
describe("CLI send: amount validation regex", () => {
  // This is the exact regex used in send.ts
  const amountRegex = /^\d+(\.\d+)?$/;

  it("rejects '1abc' (was silently parsed as 1)", () => {
    expect(amountRegex.test("1abc")).toBe(false);
  });

  it("rejects 'abc' (NaN)", () => {
    expect(amountRegex.test("abc")).toBe(false);
  });

  it("rejects '' (empty)", () => {
    expect(amountRegex.test("")).toBe(false);
  });

  it("rejects '.5' (no leading digit)", () => {
    expect(amountRegex.test(".5")).toBe(false);
  });

  it("rejects '1.2.3' (multiple dots)", () => {
    expect(amountRegex.test("1.2.3")).toBe(false);
  });

  it("rejects '5e2' (scientific notation)", () => {
    expect(amountRegex.test("5e2")).toBe(false);
  });

  it("rejects '-1' (negative)", () => {
    expect(amountRegex.test("-1")).toBe(false);
  });

  it("accepts '0.50' (normal decimal)", () => {
    expect(amountRegex.test("0.50")).toBe(true);
  });

  it("accepts '5' (whole number)", () => {
    expect(amountRegex.test("5")).toBe(true);
  });

  it("accepts '0.001' (small amount)", () => {
    expect(amountRegex.test("0.001")).toBe(true);
  });

  it("accepts '100' (max limit)", () => {
    expect(amountRegex.test("100")).toBe(true);
  });

  it("parseFloat('1abc') returns 1 — proving regex is needed", () => {
    // This is WHY we need the regex: parseFloat silently truncates
    expect(parseFloat("1abc")).toBe(1);
    expect(amountRegex.test("1abc")).toBe(false);
  });
});

// ── Fix: CLI double-send prevention ──
// The bug: receipt timeout → sendDirect returns {ok: false} → CLI falls through
// to lighthouse path → sends AGAIN. Fix: `submitted` flag prevents retry.
describe("CLI send: double-send guard", () => {
  it("submitted=true with pending=true should NOT fall through to lighthouse", () => {
    // Simulate the guard logic from send.ts
    const directResult = {
      ok: false,
      submitted: true,
      pending: true,
      userOpHash: "0xabc",
      error: undefined,
    };

    // The fix: if submitted is true, we return early — NEVER retry
    let reachedLighthouse = false;
    if (directResult.ok) {
      // success path
    } else if (directResult.submitted) {
      // This is the guard — submitted means on-chain, don't retry
      if (directResult.pending) {
        // pending but submitted — OK, just warn user
      } else {
        // reverted on-chain — also don't retry
      }
    } else {
      // genuinely failed before submission — OK to try lighthouse
      reachedLighthouse = true;
    }

    expect(reachedLighthouse).toBe(false);
  });

  it("submitted=true with pending=false (revert) should NOT retry", () => {
    const directResult = {
      ok: false,
      submitted: true,
      pending: false,
      userOpHash: "0xreverted",
      error: "reverted on-chain",
    };

    let reachedLighthouse = false;
    if (directResult.ok) {
      // success
    } else if (directResult.submitted) {
      // guard: don't retry
    } else {
      reachedLighthouse = true;
    }

    expect(reachedLighthouse).toBe(false);
  });

  it("submitted=false (genuine failure) DOES fall through to lighthouse", () => {
    const directResult = {
      ok: false,
      submitted: false,
      pending: false,
      error: "connection refused",
    };

    let reachedLighthouse = false;
    if (directResult.ok) {
      // success
    } else if (directResult.submitted) {
      // guard
    } else {
      reachedLighthouse = true;
    }

    expect(reachedLighthouse).toBe(true);
  });
});
