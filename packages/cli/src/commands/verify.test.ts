/**
 * Tests for `simple verify <url>` (#95) — endpoint round-trip checker.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const holder: { succeed: Record<string, unknown> | null } = { succeed: null };

vi.mock("../store.js", () => ({
  resolveStore: () => "/tmp/verify-test",
  loadCredentials: () => ({ eoa: "0x1111111111111111111111111111111111111111" }),
}));

vi.mock("../output.js", () => ({
  fail: (_json: boolean, message: string) => { throw new Error(`FAIL: ${message}`); },
  succeed: (_json: boolean, data: Record<string, unknown>) => { holder.succeed = data; },
}));

let verify: (args: string[]) => Promise<void>;

beforeEach(async () => {
  holder.succeed = null;
  vi.spyOn(console, "log").mockImplementation(() => {});
  ({ verify } = await import("./verify.js"));
});

afterEach(() => { vi.restoreAllMocks(); });

describe("simple verify (#95)", () => {
  it("PASS on 2xx + { ok:true, id } and normalizes a base URL to /report", async () => {
    let calledUrl = "";
    globalThis.fetch = vi.fn().mockImplementation((u: string) => {
      calledUrl = u;
      return Promise.resolve(new Response(JSON.stringify({ ok: true, id: "rep_ok" }), { status: 200 }));
    }) as never;

    await verify(["https://api.example.com", "--json"]);

    expect(calledUrl).toBe("https://api.example.com/report"); // base URL → endpoint
    expect(holder.succeed).toMatchObject({ ok: true, verdict: "pass", reportId: "rep_ok" });
  });

  it("GATED on 402 (x402 gate active)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 402 })) as never;
    await verify(["https://api.example.com/report", "--json"]);
    expect(holder.succeed).toMatchObject({ ok: true, verdict: "gated", status: 402 });
  });

  it("REJECTED on 4xx with a structured reason", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: false, reason: "invalid_type", valid_types: ["error", "suggestion", "metric", "dx"] }), { status: 400 }),
    ) as never;
    await verify(["https://api.example.com/report", "--json"]);
    expect(holder.succeed).toMatchObject({ ok: true, verdict: "rejected", reason: "invalid_type" });
  });

  it("FAILs on 5xx", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("boom", { status: 500 })) as never;
    await expect(verify(["https://api.example.com/report", "--json"])).rejects.toThrow(/unexpected response \(HTTP 500\)/);
  });

  it("FAILs when the endpoint is unreachable", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("ENOTFOUND")) as never;
    await expect(verify(["https://nope.example.com/report", "--json"])).rejects.toThrow(/unreachable/);
  });

  it("requires a url", async () => {
    await expect(verify(["--json"])).rejects.toThrow(/Usage: simple verify/);
  });
});
