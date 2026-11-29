/**
 * GROOM — Deep review of an issue to suggest a concrete outcome.
 *
 * This is the "escalation" path. When an issue needs more thought than
 * fast triage can provide, `agent:groom` triggers the deep model to:
 *
 * 1. Read the issue + any existing comments
 * 2. Read the actual source files from the repo
 * 3. Analyze the codebase context with the deep model
 * 4. Post a suggested outcome: root cause, fix approach, pseudocode,
 *    acceptance criteria, risks
 * 5. If confidence is low, flag for human review
 *
 * The output is a **suggestion**, not an implementation.
 * A human reviews and approves before `agent:developer` runs.
 */

import type { Env } from "../index.js";
import { claude } from "../claude.js";
import { github } from "../github.js";

/** What the deep model returns */
interface GroomOutcome {
  understanding: string;
  rootCause: string;
  suggestedFix: {
    approach: string;
    affectedFiles: Array<{ path: string; whatChanges: string }>;
    pseudocode: string;
    testStrategy: string;
    testCode?: string;
  };
  acceptanceCriteria: string[];
  risks: string[];
  openQuestions: string[];
  confidence: "high" | "medium" | "low";
  estimatedEffort: "trivial" | "small" | "medium" | "large" | "xl";
  alternativeApproaches: Array<{ name: string; description: string; tradeoff: string }>;
  recommendation: "implement" | "needs_discussion" | "wont_fix" | "needs_more_info";
  recommendationReason: string;
}

export async function groom(issueNumber: number, env: Env): Promise<any> {
  const ai = claude(env);
  const gh = github(env);

  const issue = await gh.getIssue(issueNumber);
  if (!issue) return { error: "issue not found" };

  // Gather all comments for context
  const comments = await gh.api(`/issues/${issueNumber}/comments`);
  const commentContext = comments
    ?.slice(0, 10)
    .map((c: any) => `@${c.user?.login}: ${c.body?.slice(0, 500)}`)
    .join("\n\n");

  // Determine which files to read based on issue content
  const { result: fileScan } = await ai.fast<{ files: string[] }>(
    `You scan issue descriptions to identify which source files in the Simple Wallet repo are relevant.
Monorepo structure:
- packages/cli/src/ — CLI commands
- packages/core/src/ — SDK (sendSbc, balance, derive)
- packages/agent/src/ — agent SDK re-exports
- packages/extension/ — browser extension
- workers/lighthouse/src/index.ts — main backend (6000+ lines)
- workers/relay/src/index.ts — ERC-4337 bundler/paymaster
- workers/mcp/src/index.ts — MCP server
- workers/directory/src/index.ts — username registry
- workers/auth/src/index.ts — OAuth
- workers/gas-sponsor/src/index.ts — gas sponsor
- workers/site/src/index.ts — landing page
- workers/agent/src/ — this agent
Return JSON: { "files": ["path/to/relevant/file.ts", ...] } (max 8 files)`,
    `Which files are relevant to this issue?

Title: ${issue.title}
Body: ${issue.body?.slice(0, 2000)}
Labels: ${issue.labels?.map((l: any) => l.name).join(", ")}`,
  );

  // Read the actual file contents from the repo
  const fileContents: Record<string, string> = {};
  for (const path of fileScan.files.slice(0, 8)) {
    const file = await gh.getFile(path);
    if (file?.content) {
      // GitHub base64-encodes content; take up to 4KB per file
      fileContents[path] = atob(file.content).slice(0, 4000);
    }
  }

  // ── Deep model: analyze and suggest outcome ──
  const { result: outcome, response } = await ai.deep<GroomOutcome>(
    `You are a senior engineer reviewing an issue for the Simple Wallet project.

Simple Wallet: gasless dollar wallets for AI agents on Radius (chain 723487).
Stack: TypeScript, Cloudflare Workers (Hono), vitest, ERC-4337 (smart accounts + paymaster).

Your job is to deeply analyze this issue and suggest a concrete outcome.
This is a REVIEW — your suggestion will be read by a human before any implementation.

Be specific about:
- Root cause (not just symptoms)
- Which files change and HOW (line-level if possible)
- Pseudocode for the fix
- How to test it
- What could go wrong
- Whether this should be implemented, needs discussion, or won't fix

Source code for relevant files:
${Object.entries(fileContents)
  .map(([path, content]) => `\n━━━ ${path} ━━━\n${content}`)
  .join("\n")}

Respond with JSON only.`,
    `Analyze this issue and suggest a concrete outcome.

## Issue #${issueNumber}: ${issue.title}

${issue.body}

## Discussion
${commentContext || "(no comments yet)"}

## Labels
${issue.labels?.map((l: any) => l.name).join(", ") || "(none)"}

Return JSON:
{
  "understanding": "restate the problem in your own words to confirm understanding",
  "rootCause": "what is causing this",
  "suggestedFix": {
    "approach": "step-by-step approach",
    "affectedFiles": [{ "path": "file.ts", "whatChanges": "description of change" }],
    "pseudocode": "code sketch of the fix",
    "testStrategy": "how to verify",
    "testCode": "optional vitest test code"
  },
  "acceptanceCriteria": ["criterion 1", ...],
  "risks": ["risk 1", ...],
  "openQuestions": ["question for the team", ...],
  "confidence": "high|medium|low",
  "estimatedEffort": "trivial|small|medium|large|xl",
  "alternativeApproaches": [{ "name": "...", "description": "...", "tradeoff": "..." }],
  "recommendation": "implement|needs_discussion|wont_fix|needs_more_info",
  "recommendationReason": "why this recommendation"
}`,
    { maxTokens: 8192 },
  );

  // ── Post the outcome as a structured comment ──
  const comment = formatOutcomeComment(outcome, response.model);
  await gh.commentOnIssue(issueNumber, comment);

  // Update labels based on recommendation
  await gh.removeLabel(issueNumber, "agent:groom");
  await gh.addLabels(issueNumber, ["groomed"]);

  if (outcome.recommendation === "implement" && outcome.confidence !== "low") {
    // Ready for implementation — but still needs human to apply agent:developer
    await gh.addLabels(issueNumber, ["ready"]);
  } else if (outcome.recommendation === "needs_discussion") {
    await gh.addLabels(issueNumber, ["needs-discussion"]);
  } else if (outcome.recommendation === "needs_more_info") {
    await gh.addLabels(issueNumber, ["needs-info"]);
  } else if (outcome.recommendation === "wont_fix") {
    await gh.addLabels(issueNumber, ["wontfix"]);
  }

  return {
    action: "groom",
    issue: issueNumber,
    recommendation: outcome.recommendation,
    confidence: outcome.confidence,
    effort: outcome.estimatedEffort,
    files: outcome.suggestedFix.affectedFiles.map((f) => f.path),
    model: response.model,
  };
}

function formatOutcomeComment(outcome: GroomOutcome, model: string): string {
  const confidenceIcon = { high: "🟢", medium: "🟡", low: "🔴" }[outcome.confidence];
  const recIcon = {
    implement: "✅",
    needs_discussion: "💬",
    wont_fix: "🚫",
    needs_more_info: "❓",
  }[outcome.recommendation];

  let md = `## 🔍 Suggested Outcome

${recIcon} **Recommendation: ${outcome.recommendation}** — ${outcome.recommendationReason}
${confidenceIcon} Confidence: **${outcome.confidence}** · Effort: **${outcome.estimatedEffort}**

### Understanding
${outcome.understanding}

### Root Cause
${outcome.rootCause}

### Fix Approach
${outcome.suggestedFix.approach}

### Affected Files
${outcome.suggestedFix.affectedFiles.map((f) => `| \`${f.path}\` | ${f.whatChanges} |`).join("\n")}

### Pseudocode
\`\`\`typescript
${outcome.suggestedFix.pseudocode}
\`\`\`

### Test Strategy
${outcome.suggestedFix.testStrategy}`;

  if (outcome.suggestedFix.testCode) {
    md += `

### Test Code
\`\`\`typescript
${outcome.suggestedFix.testCode}
\`\`\``;
  }

  md += `

### Acceptance Criteria
${outcome.acceptanceCriteria.map((c) => `- [ ] ${c}`).join("\n")}`;

  if (outcome.risks.length) {
    md += `

### Risks
${outcome.risks.map((r) => `- ⚠️ ${r}`).join("\n")}`;
  }

  if (outcome.openQuestions.length) {
    md += `

### Open Questions
${outcome.openQuestions.map((q) => `- ❓ ${q}`).join("\n")}`;
  }

  if (outcome.alternativeApproaches.length) {
    md += `

### Alternative Approaches
${outcome.alternativeApproaches.map((a) => `| **${a.name}** | ${a.description} | _Tradeoff: ${a.tradeoff}_ |`).join("\n")}`;
  }

  md += `

---
*Reviewed by simple-agent (${model}). Apply \`agent:developer\` to implement, or discuss in comments.*`;

  return md;
}
