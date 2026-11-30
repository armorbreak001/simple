import { describe, it, expect, vi } from "vitest";
import { payWithRetry, type PayDeps } from "./bounty-pay.js";

// Build a fetch mock that returns scripted JSON responses for /send/prepare and
// /send/execute, in call order per endpoint.
function makeFetch(prepareResults: unknown[], executeResults: unknown[]) {
  let prep = 0, exec = 0;
  const calls = { prepare: 0, execute: 0 };
  const fetchFn = vi.fn((url: string) => {
    if (url.endsWith("/send/prepare")) {
      calls.prepare++;
      return Promise.resolve(new Response(JSON.stringify(prepareResults[prep++]), { status: 200 }));
    }
    if (url.endsWith("/send/execute")) {
      calls.execute++;
      const body = executeResults[exec++];
      return Promise.resolve(new Response(JSON.stringify(body), { status: (body as { ok?: boolean }).ok ? 200 : 409 }));
    }
    throw new Error(`unexpected url ${url}`);
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

const baseDeps = (fetchFn: typeof fetch): PayDeps => ({
  lighthouse: "https://lighthouse.test",
  bountyEoa: "0x5e54388e6df12733d31789f7c53d4de65823f80a",
  signUserOpHash: async () => "0xsignature",
  fetchFn,
  sleep: async () => {}, // no real delay in tests
});

describe("bounty-pay payWithRetry (#87)", () => {
  it("pays on the first attempt when execute succeeds", async () => {
    const { fetchFn, calls } = makeFetch(
      [{ ok: true, sessionId: "s1", userOpHash: "0xhash1" }],
      [{ ok: true, txHash: "0xtx1" }],
    );
    const res = await payWithRetry("0xagent", "0.001", baseDeps(fetchFn));
    expect(res).toEqual({ ok: true, txHash: "0xtx1", attempts: 1 });
    expect(calls).toEqual({ prepare: 1, execute: 1 });
  });

  it("retries the full prepare→execute flow on nonce_conflict and then succeeds", async () => {
    const { fetchFn, calls } = makeFetch(
      // Two prepares — the second must fetch a fresh nonce after the conflict.
      [
        { ok: true, sessionId: "s1", userOpHash: "0xhash1" },
        { ok: true, sessionId: "s2", userOpHash: "0xhash2" },
      ],
      [
        { ok: false, reason: "nonce_conflict" },
        { ok: true, txHash: "0xtx2" },
      ],
    );
    const res = await payWithRetry("0xagent", "0.001", baseDeps(fetchFn));
    expect(res).toEqual({ ok: true, txHash: "0xtx2", attempts: 2 });
    // Critically, it re-prepared (did not just re-execute the stale session).
    expect(calls).toEqual({ prepare: 2, execute: 2 });
  });

  it("gives up after maxAttempts of persistent nonce_conflict and returns a failure", async () => {
    const { fetchFn, calls } = makeFetch(
      [
        { ok: true, sessionId: "s1", userOpHash: "0xh" },
        { ok: true, sessionId: "s2", userOpHash: "0xh" },
        { ok: true, sessionId: "s3", userOpHash: "0xh" },
      ],
      [
        { ok: false, reason: "nonce_conflict" },
        { ok: false, reason: "nonce_conflict" },
        { ok: false, reason: "nonce_conflict" },
      ],
    );
    const res = await payWithRetry("0xagent", "0.001", { ...baseDeps(fetchFn), maxAttempts: 3 });
    expect(res).toEqual({ ok: false, step: "execute", reason: "nonce_conflict", attempts: 3 });
    expect(calls).toEqual({ prepare: 3, execute: 3 });
  });

  it("does NOT retry on a non-nonce failure (e.g. insufficient balance)", async () => {
    const { fetchFn, calls } = makeFetch(
      [{ ok: true, sessionId: "s1", userOpHash: "0xh" }],
      [{ ok: false, reason: "insufficient_balance" }],
    );
    const res = await payWithRetry("0xagent", "0.001", baseDeps(fetchFn));
    expect(res).toEqual({ ok: false, step: "execute", reason: "insufficient_balance", attempts: 1 });
    expect(calls).toEqual({ prepare: 1, execute: 1 });
  });

  it("fails fast if prepare itself fails", async () => {
    const { fetchFn, calls } = makeFetch(
      [{ ok: false, reason: "denylisted" }],
      [],
    );
    const res = await payWithRetry("0xagent", "0.001", baseDeps(fetchFn));
    expect(res).toEqual({ ok: false, step: "prepare", reason: "denylisted", attempts: 1 });
    expect(calls).toEqual({ prepare: 1, execute: 0 });
  });
});
