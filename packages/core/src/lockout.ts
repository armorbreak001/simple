/**
 * Brute-force lockout logic — pure functions so they can be tested without Chrome.
 *
 * State shape (stored in chrome.storage.local):
 *   fails: number       — consecutive failed unlock attempts
 *   nextAttemptAt: number — Date.now() timestamp when the next attempt is allowed
 */

const MAX_FAILURES = 10;
const BACKOFF_CAP_MS = 15 * 60 * 1000; // 15 minutes

export interface LockoutState {
  fails: number;
  nextAttemptAt: number;
}

export const EMPTY_LOCKOUT: LockoutState = { fails: 0, nextAttemptAt: 0 };

/** Delay in ms for a given failure count (1s, 2s, 4s, 8s, … capped at 15 min) */
export function backoffMs(fails: number): number {
  if (fails <= 0) return 0;
  return Math.min(1000 * Math.pow(2, fails - 1), BACKOFF_CAP_MS);
}

export interface LockoutDecision {
  allowed: boolean;
  /** If not allowed, ms until the caller may retry */
  retryAfterMs?: number;
  /** True when the vault should be wiped (10 consecutive failures) */
  wipe?: boolean;
}

/** Decide whether an unlock attempt is allowed right now. */
export function canAttempt(state: LockoutState, now: number): LockoutDecision {
  if (state.fails >= MAX_FAILURES) {
    return { allowed: false, wipe: true };
  }
  if (now < state.nextAttemptAt) {
    return { allowed: false, retryAfterMs: state.nextAttemptAt - now };
  }
  return { allowed: true };
}

/** Return updated state after a failed unlock attempt. */
export function recordFailure(state: LockoutState, now: number): LockoutState {
  const fails = state.fails + 1;
  if (fails >= MAX_FAILURES) {
    return { fails, nextAttemptAt: 0 };
  }
  return { fails, nextAttemptAt: now + backoffMs(fails) };
}

/** Return fresh state after a successful unlock. */
export function recordSuccess(): LockoutState {
  return { ...EMPTY_LOCKOUT };
}

export const MAX_UNLOCK_FAILURES = MAX_FAILURES;
