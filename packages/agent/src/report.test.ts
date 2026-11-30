/**
 * Tests for the SDK report() helper (#95) — x402-aware feedback submission.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const FAKE_CREDS = {
  privateKey: "0xtest-key-not-used" as `0x${string}`,
  eoa: "0x1111111111111111111111111111111111111111" as `0x${string}`,
  smartAccount: "0x2222222222222222222222222222222222222222" as `0x${string}`,
  chain: { id: 723487, rpc: "https://rpc.radiustech.xyz" },
  relay: "https://relay.test",
  sbc: "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb" as `0x${string}`,
  entryPoint: "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F" as `0x${string}`,
  factory: "0x7d8fB3E53d345601a02C3214e314f28668510b03" as `0x${string}`,
  directory: "https://directory.test",
  lighthouse: "https://api.test",
};

// ── Mocks ──
const sendSbc = vi.fn();
let x402CallCount = 0;
let x402Behavior: "empty-then-ok" | "ok" | "always-402" = "ok";

vi.mock("./send.js", () => ({
  sendSbc: (...args: unknown[]) => sendSbc(...args),
}));

vi.mock("radius-sdk/client", () => ({
  createRadiusFetch: () => async () => {
    x402CallCount++;
    if (x402Behavior === "always-402") return new Response(JSON.stringify({ ok: false }), { status: 402 });
    if (x402Behavior === "empty-then-ok" && x402CallCount === 1) {
      throw new Error("insufficient balance for transfer"); // empty EOA → settlement throws
    }
    return new Response(JSON.stringify({ ok: true, id: "rep_x402" }), { status: 200 });
  },
}));

let report: typeof import("./report.js").report;

beforeEach(async () => {
  x402CallCount = 0;
  x402Behavior = "ok";
  sendSbc.mockReset();
  sendSbc.mockResolvedValue({ confirmed: true, txHash: "0xabc" });
  ({ report } = await import("./report.js"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("report() — SDK feedback helper (#95)", () => {
  it("submits directly when the gate is off (200), without x402 or top-up", async () => {
    let sentBody: Record<string, unknown> = {};
    globalThis.fetch = vi.fn().mockImplementation((_url: string, init: { body: string }) => {
      sentBody = JSON.parse(init.body);
      return Promise.resolve(new Response(JSON.stringify({ ok: true, id: "rep_free" }), { status: 200 }));
    }) as never;

    const res = await report(FAKE_CREDS, "gate is off", { type: "dx", url: "https://x.test", context: { expected: "ok" } });

    expect(res).toEqual({ ok: true, id: "rep_free" });
    expect(sendSbc).not.toHaveBeenCalled();
    expect(x402CallCount).toBe(0);
    // Body carries type + merged context.
    expect(sentBody.type).toBe("dx");
    const ctx = sentBody.context as Record<string, unknown>;
    expect(ctx.source).toBe("simple-agent-sdk");
    expect(ctx.url).toBe("https://x.test");
    expect(ctx.expected).toBe("ok");
  });

  it("tops up the EOA from the SA and retries when the first x402 payment fails", async () => {
    x402Behavior = "empty-then-ok";
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 402 })) as never;

    const res = await report(FAKE_CREDS, "needs top-up");

    expect(res.ok).toBe(true);
    expect(res.id).toBe("rep_x402");
    expect(sendSbc).toHaveBeenCalledTimes(1);
    expect(sendSbc).toHaveBeenCalledWith(FAKE_CREDS, FAKE_CREDS.eoa, expect.any(BigInt));
    expect(x402CallCount).toBe(2); // fail, then success after top-up
  });

  it("returns payment_required when the wallet still cannot pay", async () => {
    x402Behavior = "always-402";
    sendSbc.mockRejectedValue(new Error("insufficient balance"));
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 402 })) as never;

    const res = await report(FAKE_CREDS, "still broken");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("payment_required");
  });

  it("surfaces the server's structured error (invalid_type)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ ok: false, reason: "invalid_type", valid_types: ["error", "suggestion", "metric", "dx"] }),
        { status: 400 },
      ),
    ) as never;

    const res = await report(FAKE_CREDS, "x", { type: "nonsense" as never });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("invalid_type");
    expect(res.valid_types).toContain("dx");
    expect(x402CallCount).toBe(0); // a 400 is not a 402
  });

  it("rejects an empty message before any network call", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as never;
    const res = await report(FAKE_CREDS, "   ");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("missing_message");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
