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
  fast: "claude-haiku-5-5",
  deep: "claude-sonnet-4-6",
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

    const isThinkingModel = model.includes("5-5") || model.includes("4-6") || model.includes("4-5");
    const maxTokens = opts?.maxTokens ?? 4096;

    const body: Record<string, unknown> = {
      model,
      max_tokens: isThinkingModel ? maxTokens + 5000 : maxTokens,
      system,
      messages,
    };

    // Extended thinking: use adaptive for newer models
    if (isThinkingModel) {
      body.thinking = { type: "adaptive" };
    }

    // Only set temperature for models that support it (older non-thinking models)
    if (opts?.temperature !== undefined && !isThinkingModel) {
      body.temperature = opts.temperature;
    }

    const resp = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Claude API ${resp.status} (${tier}/${model}): ${text}`);
    }

    const data = (await resp.json()) as any;
    // Handle extended thinking: content blocks may include "thinking" and "text" types
    // Extract the last text block (thinking blocks come first)
    let content = "";
    if (Array.isArray(data.content)) {
      for (const block of data.content) {
        if (block.type === "text") content = block.text;
      }
    }
    if (!content) {
      console.error(`No text block in Claude response. Content types: ${JSON.stringify(data.content?.map((b: any) => b.type))}. Full response keys: ${Object.keys(data)}`);
    }
    return { content, model: data.model, tier, usage: data.usage, raw: data };
  }

  /** Parse JSON from Claude response (handles markdown fences, tolerant) */
  function parseJson<T>(text: string): T {
    if (!text || !text.trim()) {
      throw new Error(`Claude returned empty response`);
    }
    let json = text;
    // Try extracting from markdown fences
    const fenceMatch = json.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
    if (fenceMatch) json = fenceMatch[1];
    // Try extracting a JSON object from surrounding text
    if (!json.trim().startsWith("{") && !json.trim().startsWith("[")) {
      const objMatch = json.match(/(\{[\s\S]*\})/);
      if (objMatch) json = objMatch[1];
    }
    try {
      return JSON.parse(json.trim());
    } catch (e) {
      console.error(`Failed to parse Claude JSON. Raw response (first 500 chars): ${text.slice(0, 500)}`);
      throw new Error(`Failed to parse Claude response as JSON: ${(e as Error).message}`);
    }
  }

  /** Fast tier — Haiku. Quick triage, classification, yes/no decisions. */
  async function fast<T>(system: string, prompt: string, opts?: { maxTokens?: number }): Promise<{ result: T; response: ClaudeResponse }> {
    const resp = await call(system, [{ role: "user", content: prompt }], {
      model: MODELS.fast,
      maxTokens: opts?.maxTokens ?? 2048,
    });
    return { result: parseJson<T>(resp.content), response: resp };
  }

  /** Deep tier — Sonnet/Opus. Outcome suggestion, fix design, code analysis. */
  async function deep<T>(system: string, prompt: string, opts?: { maxTokens?: number }): Promise<{ result: T; response: ClaudeResponse }> {
    const resp = await call(system, [{ role: "user", content: prompt }], {
      model: MODELS.deep,
      maxTokens: opts?.maxTokens ?? 8192,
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
