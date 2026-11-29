/**
 * Shared Claude API client for GitHub Actions scripts.
 *
 * Two-tier model strategy:
 *   - FAST (Haiku): quick triage, classification, duplicate detection
 *   - DEEP (Sonnet): outcome suggestion, fix design, code review
 */

const MODELS = {
  fast: "claude-haiku-5-5",
  deep: "claude-sonnet-4-6",
};

const API_URL = "https://api.anthropic.com/v1/messages";

export async function callClaude(system, prompt, opts = {}) {
  const model = opts.model ?? MODELS.fast;
  const tier = model === MODELS.deep ? "deep" : "fast";

  const body = {
    model,
    max_tokens: opts.maxTokens ?? 4096,
    system,
    messages: [{ role: "user", content: prompt }],
    thinking: { type: "adaptive" },
  };

  const resp = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Claude API ${resp.status} (${tier}/${model}): ${text}`);
  }

  const data = await resp.json();

  // Extract text from content blocks (may include thinking blocks)
  let content = "";
  if (Array.isArray(data.content)) {
    for (const block of data.content) {
      if (block.type === "text") content = block.text;
    }
  }

  return { content, model: data.model, tier, usage: data.usage };
}

export function parseJson(text) {
  if (!text?.trim()) throw new Error("Claude returned empty response");

  let json = text;
  const fence = json.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
  if (fence) json = fence[1];
  if (!json.trim().startsWith("{") && !json.trim().startsWith("[")) {
    const obj = json.match(/(\{[\s\S]*\})/);
    if (obj) json = obj[1];
  }

  try {
    return JSON.parse(json.trim());
  } catch (e) {
    // Attempt to repair truncated JSON (e.g., token limit cut the response)
    // Strategy: walk the string tracking actual JSON structure (not naive counting,
    // which breaks when strings contain brackets/braces)
    let repaired = json.trim();

    // Phase 1: close an unterminated string
    // Walk char-by-char to determine if we're inside a string
    let inString = false;
    let escaped = false;
    for (let i = 0; i < repaired.length; i++) {
      const ch = repaired[i];
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === '"') inString = !inString;
    }
    if (inString) {
      // Strip any trailing incomplete escape sequence
      repaired = repaired.replace(/\\+$/, "");
      repaired += '"';
    }

    // Phase 2: close open arrays/objects using a stack that only counts
    // brackets/braces OUTSIDE of strings
    const stack = [];
    inString = false;
    escaped = false;
    for (let i = 0; i < repaired.length; i++) {
      const ch = repaired[i];
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === "{") stack.push("}");
      else if (ch === "[") stack.push("]");
      else if (ch === "}" || ch === "]") stack.pop();
    }

    // Strip any trailing comma before closing (invalid JSON)
    repaired = repaired.replace(/,\s*$/, "");

    // Close in reverse order
    while (stack.length) repaired += stack.pop();

    try {
      const result = JSON.parse(repaired);
      console.warn("⚠️ JSON was truncated — repaired with best-effort closing brackets");
      return result;
    } catch {
      throw new Error(`JSON parse failed (original: ${e.message}). First 500 chars: ${json.slice(0, 500)}`);
    }
  }
}

export async function askJson(system, prompt, opts = {}) {
  const resp = await callClaude(system, prompt, opts);
  return { result: parseJson(resp.content), response: resp };
}

export async function fast(system, prompt, opts = {}) {
  return askJson(system, prompt, { ...opts, model: MODELS.fast });
}

export async function deep(system, prompt, opts = {}) {
  return askJson(system, prompt, { ...opts, model: MODELS.deep, maxTokens: opts.maxTokens ?? 16384 });
}

/**
 * Two-tier: fast model triages, escalates to deep if needed.
 */
export async function tiered({ triageSystem, triagePrompt, shouldEscalate, outcomeSystem, outcomePrompt, outcomeMaxTokens }) {
  const { result: triage, response: triageResp } = await fast(triageSystem, triagePrompt);

  if (!shouldEscalate(triage)) {
    return { triage, escalated: false, models: [triageResp.model] };
  }

  const { result: outcome, response: outcomeResp } = await deep(
    outcomeSystem,
    outcomePrompt(triage),
    { maxTokens: outcomeMaxTokens },
  );

  return { triage, outcome, escalated: true, models: [triageResp.model, outcomeResp.model] };
}

export { MODELS };
