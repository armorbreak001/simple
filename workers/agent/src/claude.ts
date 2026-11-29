/**
 * Claude API client for Cloudflare Workers.
 * Uses the Anthropic Messages API directly (no SDK dependency).
 */

import type { Env } from "./index.js";

export interface ClaudeMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ClaudeResponse {
  content: string;
  model: string;
  usage: { input_tokens: number; output_tokens: number };
}

export function claude(env: Env) {
  const API_URL = "https://api.anthropic.com/v1/messages";

  async function ask(
    system: string,
    messages: ClaudeMessage[],
    opts?: { model?: string; maxTokens?: number; temperature?: number },
  ): Promise<ClaudeResponse> {
    const model = opts?.model ?? "claude-sonnet-4-20250514";
    const maxTokens = opts?.maxTokens ?? 4096;

    const resp = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        system,
        messages,
        temperature: opts?.temperature ?? 0.3,
      }),
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Claude API ${resp.status}: ${text}`);
    }

    const data = (await resp.json()) as any;
    const content = data.content?.[0]?.text ?? "";
    return {
      content,
      model: data.model,
      usage: data.usage,
    };
  }

  /** Ask Claude and expect structured JSON back */
  async function askJson<T>(system: string, prompt: string, opts?: Parameters<typeof ask>[2]): Promise<T> {
    const result = await ask(system, [{ role: "user", content: prompt }], opts);
    // Extract JSON from response (handle markdown code blocks)
    let json = result.content;
    const fenceMatch = json.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
    if (fenceMatch) json = fenceMatch[1];
    return JSON.parse(json.trim());
  }

  return { ask, askJson };
}
