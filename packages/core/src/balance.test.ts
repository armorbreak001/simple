import { describe, it, expect } from "vitest";
import { formatUsd } from "./balance";

describe("formatUsd", () => {
  it("formats zero", () => {
    expect(formatUsd(0n)).toBe("0.00");
  });

  it("formats small amount (0.02 SBC = 20000 raw)", () => {
    expect(formatUsd(20000n)).toBe("0.02");
  });

  it("formats whole number (1 SBC = 1000000 raw)", () => {
    expect(formatUsd(1000000n)).toBe("1.00");
  });

  it("formats large amount (1234.56 SBC)", () => {
    expect(formatUsd(1234560000n)).toBe("1234.56");
  });

  it("truncates to 2 decimal places", () => {
    // 0.123456 SBC = 123456 raw → should show 0.12
    expect(formatUsd(123456n)).toBe("0.12");
  });
});
