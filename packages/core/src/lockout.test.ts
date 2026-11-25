import { describe, it, expect } from "vitest";
import {
  canAttempt,
  recordFailure,
  recordSuccess,
  backoffMs,
  EMPTY_LOCKOUT,
  MAX_UNLOCK_FAILURES,
} from "./lockout";

describe("lockout", () => {
  it("allows first attempt on empty state", () => {
    const decision = canAttempt(EMPTY_LOCKOUT, Date.now());
    expect(decision.allowed).toBe(true);
  });

  it("backoff increases exponentially", () => {
    expect(backoffMs(0)).toBe(0);
    expect(backoffMs(1)).toBe(1000);
    expect(backoffMs(2)).toBe(2000);
    expect(backoffMs(3)).toBe(4000);
    expect(backoffMs(4)).toBe(8000);
    expect(backoffMs(5)).toBe(16000);
  });

  it("backoff caps at 15 minutes", () => {
    expect(backoffMs(20)).toBe(15 * 60 * 1000);
    expect(backoffMs(100)).toBe(15 * 60 * 1000);
  });

  it("blocks attempt during backoff window", () => {
    const now = 1000000;
    const state = recordFailure(EMPTY_LOCKOUT, now);
    expect(state.fails).toBe(1);
    expect(state.nextAttemptAt).toBe(now + 1000);

    const decision = canAttempt(state, now + 500);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterMs).toBe(500);
  });

  it("allows attempt after backoff window", () => {
    const now = 1000000;
    const state = recordFailure(EMPTY_LOCKOUT, now);
    const decision = canAttempt(state, now + 2000);
    expect(decision.allowed).toBe(true);
  });

  it("triggers wipe after max failures", () => {
    let state = { ...EMPTY_LOCKOUT };
    const now = 1000000;

    for (let i = 0; i < MAX_UNLOCK_FAILURES; i++) {
      state = recordFailure(state, now + i * 100000);
    }

    expect(state.fails).toBe(MAX_UNLOCK_FAILURES);
    const decision = canAttempt(state, now + 10000000);
    expect(decision.allowed).toBe(false);
    expect(decision.wipe).toBe(true);
  });

  it("success resets the lockout", () => {
    let state = recordFailure(EMPTY_LOCKOUT, 1000);
    state = recordFailure(state, 5000);
    expect(state.fails).toBe(2);

    state = recordSuccess();
    expect(state.fails).toBe(0);
    expect(state.nextAttemptAt).toBe(0);
  });
});
