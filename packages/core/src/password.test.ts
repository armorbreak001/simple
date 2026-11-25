import { describe, it, expect } from "vitest";
import { checkPassword, isLegacyPasswordLength, PASSWORD_MIN_LENGTH } from "./password";

describe("password policy", () => {
  it("rejects short passwords", async () => {
    const result = await checkPassword("short");
    expect(result.valid).toBe(false);
    expect(result.feedback.length).toBeGreaterThan(0);
  });

  it("rejects 11-character passwords", async () => {
    const result = await checkPassword("abcdefghijk");
    expect(result.valid).toBe(false);
  });

  it("minimum length is 12", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
  });

  it("accepts strong 12+ char passwords", async () => {
    const result = await checkPassword("MyStr0ng!Pass#word99");
    expect(result.valid).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(3);
  });

  it("isLegacyPasswordLength detects 6-11 char passwords", () => {
    expect(isLegacyPasswordLength("123456")).toBe(true);
    expect(isLegacyPasswordLength("12345678901")).toBe(true);
    expect(isLegacyPasswordLength("12345")).toBe(false);
    expect(isLegacyPasswordLength("123456789012")).toBe(false);
  });

  it("returns a strength label", async () => {
    const weak = await checkPassword("aaa");
    expect(["weak", "fair", "good", "strong"]).toContain(weak.label);
  });
});
