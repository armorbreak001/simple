/**
 * Claude API client for Cloudflare Workers.
 *
 * Two-tier model strategy:
 *   - FAST (Haiku): quick triage, classification, duplicate detection
 *   - DEEP (Opus): outcome suggestion, fix design, code review
 *
 * The fast model decides whether escalation to the deep model is needed.
 */

import type { Env } from "./index.js";

export interface ClaudeMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ClaudeResponse {
  content: string;
  model: string;
  tier: "fast" | "deep";
  usage: { input_tokens: number; output_tokens: number };
}

/** Model IDs for each tier */
const MODELS = {
  fast: "claude-haiku-4-20250414",
  deep: "claude-sonnet-4-20250514",
} as const;

export function claude(env: Env) {
  const API_URL = "https://api.anthropic.com/v1/messages";

  async function call(
    system: string,
    messages: ClaudeMessage[],
    opts?: { model?: string; maxTokens?: number; temperature?: number },
  ): Promise<ClaudeResponse & { raw: any }> {
    const model = opts?.model ?? MODELS.fast;
    const tier = model === MODELS.deep ? "deep" : "fast";

    const resp = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: opts?.maxTokens ?? 4096,
        system,
        messages,
        temperature: opts?.temperature ?? 0.3,
      }),
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Claude API ${resp.status} (${tier}/${model}): ${text}`);
    }

    const data = (await resp.json()) as any;
    const content = data.content?.[0]?.text ?? "";
    return { content, model: data.model, tier, usage: data.usage, raw: data };
  }

  /** Parse JSON from Claude response (handles markdown fences) */
  function parseJson<T>(text: string): T {
    let json = text;
    const fenceMatch = json.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
    if (fenceMatch) json = fenceMatch[1];
    return JSON.parse(json.trim());
  }

  /** Fast tier — Haiku. Quick triage, classification, yes/no decisions. */
  async function fast<T>(system: string, prompt: string, opts?: { maxTokens?: number }): Promise<{ result: T; response: ClaudeResponse }> {
    const resp = await call(system, [{ role: "user", content: prompt }], {
      model: MODELS.fast,
      maxTokens: opts?.maxTokens ?? 2048,
      temperature: 0.2,
    });
    return { result: parseJson<T>(resp.content), response: resp };
  }

  /** Deep tier — Sonnet/Opus. Outcome suggestion, fix design, code analysis. */
  async function deep<T>(system: string, prompt: string, opts?: { maxTokens?: number }): Promise<{ result: T; response: ClaudeResponse }> {
    const resp = await call(system, [{ role: "user", content: prompt }], {
      model: MODELS.deep,
      maxTokens: opts?.maxTokens ?? 8192,
      temperature: 0.3,
    });
    return { result: parseJson<T>(resp.content), response: resp };
  }

  /**
   * Two-tier ask: fast model triages, escalates to deep if needed.
   * Returns the triage AND (if escalated) the deep outcome.
   */
  async function tiered<TTriage, TOutcome>(opts: {
    triageSystem: string;
    triagePrompt: string;
    shouldEscalate: (triage: TTriage) => boolean;
    outcomeSystem: string;
    outcomePrompt: (triage: TTriage) => string;
    outcomeMaxTokens?: number;
  }): Promise<{ triage: TTriage; outcome?: TOutcome; escalated: boolean; models: string[] }> {
    const { result: triage, response: triageResp } = await fast<TTriage>(opts.triageSystem, opts.triagePrompt);

    if (!opts.shouldEscalate(triage)) {
      return { triage, escalated: false, models: [triageResp.model] };
    }

    const { result: outcome, response: outcomeResp } = await deep<TOutcome>(
      opts.outcomeSystem,
      opts.outcomePrompt(triage),
      { maxTokens: opts.outcomeMaxTokens },
    );

    return { triage, outcome, escalated: true, models: [triageResp.model, outcomeResp.model] };
  }

  return { call, fast, deep, tiered, parseJson, MODELS };
}
