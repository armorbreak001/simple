/**
 * Shared password policy — used by both background and UI.
 *
 * Rules:
 *   - Minimum 12 characters (NIST 800-63B)
 *   - zxcvbn score >= 3 (OWASP strength recommendation)
 *   - Legacy vaults with 6-char passwords are allowed to unlock
 *     but require an upgrade before sending.
 */
import { ZxcvbnFactory } from "@zxcvbn-ts/core";
import { dictionary, translations } from "@zxcvbn-ts/language-en";

const MIN_LENGTH = 12;
const MIN_SCORE = 3;
const LEGACY_MIN_LENGTH = 6;

let zxcvbn: ZxcvbnFactory | null = null;

function getZxcvbn(): ZxcvbnFactory {
  if (!zxcvbn) {
    zxcvbn = new ZxcvbnFactory({ dictionary, translations });
  }
  return zxcvbn;
}

export interface PasswordCheck {
  /** Meets current policy */
  valid: boolean;
  /** zxcvbn 0–4 score */
  score: number;
  /** Human-readable feedback */
  feedback: string[];
  /** Strength label for UI */
  label: "weak" | "fair" | "good" | "strong";
}

function labelForScore(score: number): PasswordCheck["label"] {
  if (score <= 1) return "weak";
  if (score === 2) return "fair";
  if (score === 3) return "good";
  return "strong";
}

/** Evaluate a password against the current policy. */
export async function checkPassword(password: string): Promise<PasswordCheck> {
  const result = await getZxcvbn().checkAsync(password);
  const feedback: string[] = [];

  if (password.length < MIN_LENGTH) {
    feedback.push(`At least ${MIN_LENGTH} characters required`);
  }
  if (result.score < MIN_SCORE) {
    if (result.feedback.warning) feedback.push(result.feedback.warning);
    feedback.push(...result.feedback.suggestions);
  }

  const valid = password.length >= MIN_LENGTH && result.score >= MIN_SCORE;
  return { valid, score: result.score, feedback, label: labelForScore(result.score) };
}

/** Legacy passwords (pre-upgrade) pass unlock but block send. */
export function isLegacyPasswordLength(password: string): boolean {
  return password.length >= LEGACY_MIN_LENGTH && password.length < MIN_LENGTH;
}

/** Minimum required by the new policy */
export const PASSWORD_MIN_LENGTH = MIN_LENGTH;
