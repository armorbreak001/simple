/**
 * REVIEW — Two-tier PR review.
 *
 * Tier 1 (Haiku): Quick scan — does the diff look reasonable?
 *   - Obvious bugs, missing error handling, security issues
 *   - If it looks clean → approve with a brief comment
 *
 * Tier 2 (Sonnet/Opus): Deep review — only if Tier 1 found concerns
 *   - Root cause analysis of each finding
 *   - Suggested fix for each concern
 *   - Security implications
 *   - Alternative approaches
 *
 * Most clean PRs get a fast approval. Only problematic ones
 * burn tokens on the deep model.
 */

import type { Env } from "../index.js";
import { claude } from "../claude.js";
import { github } from "../github.js";

interface QuickScan {
  looksClean: boolean;
  concerns: string[];
  securityFlags: string[];
  escalate: boolean;
  escalationReason?: string;
  quickVerdict: "approve" | "comment" | "escalate";
}

interface DeepReview {
  summary: string;
  verdict: "approve" | "request_changes" | "comment";
  findings: Array<{
    severity: "critical" | "warning" | "nit" | "praise";
    file: string;
    description: string;
    suggestedFix?: string;
  }>;
  securityAnalysis: string;
  testAssessment: string;
  overallQuality: "excellent" | "good" | "acceptable" | "needs_work" | "risky";
}

export async function review(prNumber: number, env: Env): Promise<any> {
  const ai = claude(env);
  const gh = github(env);

  const pr = await gh.getPR(prNumber);
  if (!pr) return { error: "PR not found" };

  const files = await gh.listPRFiles(prNumber);
  const diffSummary = files.map((f: any) =>
    `--- ${f.filename} (${f.status}, +${f.additions}/-${f.deletions}) ---\n${f.patch?.slice(0, 2000) ?? "(binary)"}`,
  ).join("\n\n");

  // Find linked issue context
  const issueMatch = pr.body?.match(/Closes #(\d+)/);
  let issueContext = "";
  if (issueMatch) {
    const issue = await gh.getIssue(Number(issueMatch[1]));
    if (issue) issueContext = `Linked Issue #${issue.number}: ${issue.title}\n${issue.body?.slice(0, 1000)}`;
  }

  const { triage, outcome, escalated, models } = await ai.tiered<QuickScan, DeepReview>({
    triageSystem: `You quickly scan PR diffs for the Simple Wallet project.
Check for: obvious bugs, security issues, missing error handling, hardcoded secrets.
If it looks clean, say so. Only escalate if something actually concerns you.
Respond with JSON only.`,
    triagePrompt: `Quick scan this PR:

Title: ${pr.title}
${issueContext}

Diff:
${diffSummary}

Return JSON:
{
  "looksClean": boolean,
  "concerns": ["concern if any"],
  "securityFlags": ["security issue if any"],
  "escalate": boolean,
  "escalationReason": "why (if escalating)",
  "quickVerdict": "approve|comment|escalate"
}`,
    shouldEscalate: (t) => t.escalate || t.securityFlags.length > 0,

    outcomeSystem: `You are a senior code reviewer for Simple Wallet.
Simple: gasless dollar wallets for AI agents, TypeScript, Cloudflare Workers, Hono, vitest.
Conventions: lowercase addresses, no hardcoded secrets, denylist on critical addresses.
Be constructive. Approve if solid. Request changes only for real issues.
Respond with JSON only.`,
    outcomePrompt: (t) => `Deep review needed. Quick scan flagged: ${t.concerns.join("; ")}
${t.securityFlags.length ? `Security flags: ${t.securityFlags.join("; ")}` : ""}

PR: ${pr.title}
${issueContext}

Full diff:
${diffSummary}

Return JSON:
{
  "summary": "review summary paragraph",
  "verdict": "approve|request_changes|comment",
  "findings": [{ "severity": "critical|warning|nit|praise", "file": "path", "description": "...", "suggestedFix": "..." }],
  "securityAnalysis": "security assessment",
  "testAssessment": "test coverage assessment",
  "overallQuality": "excellent|good|acceptable|needs_work|risky"
}`,
  });

  // Format the review comment based on tier
  let reviewBody: string;
  let event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";

  if (!escalated) {
    // Fast path — quick approve or comment
    if (triage.quickVerdict === "approve") {
      reviewBody = `✅ Quick review — looks good.\n\n---\n*Reviewed by simple-agent (${models[0]}) — fast path*`;
      event = "APPROVE";
    } else {
      reviewBody = `💬 Quick scan notes:\n${triage.concerns.map((c) => `- ${c}`).join("\n")}\n\n---\n*Reviewed by simple-agent (${models[0]}) — fast path*`;
      event = "COMMENT";
    }
  } else {
    // Deep path — full review
    const deep = outcome!;
    const findings = deep.findings
      .map((f) => {
        const icon = { critical: "🔴", warning: "🟡", nit: "💅", praise: "✅" }[f.severity];
        let line = `${icon} **${f.severity}** · \`${f.file}\`\n${f.description}`;
        if (f.suggestedFix) line += `\n> 💡 ${f.suggestedFix}`;
        return line;
      })
      .join("\n\n");

    reviewBody = `## 🔍 Deep Review

${deep.summary}

**Quality: ${deep.overallQuality}**

### Findings
${findings || "No specific findings."}

### Security
${deep.securityAnalysis}

### Tests
${deep.testAssessment}

---
*Reviewed by simple-agent (${models.join(" → ")}) — escalated from quick scan*`;

    const eventMap = { approve: "APPROVE" as const, request_changes: "REQUEST_CHANGES" as const, comment: "COMMENT" as const };
    event = eventMap[deep.verdict];
  }

  await gh.submitReview(prNumber, reviewBody, event);
  await gh.removeLabel(prNumber, "agent:review");

  return {
    action: "review",
    pr: prNumber,
    escalated,
    verdict: escalated ? outcome?.verdict : triage.quickVerdict,
    models,
  };
}
