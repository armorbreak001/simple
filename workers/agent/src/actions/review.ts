/**
 * REVIEW — Review a PR and post feedback.
 *
 * Triggered by: `agent:review` label on a PR
 *
 * 1. Read the PR diff
 * 2. Read the linked issue
 * 3. Claude reviews: correctness, security, style, tests
 * 4. Posts a PR review (approve, request changes, or comment)
 * 5. Removes `agent:review`
 */

import type { Env } from "../index.js";
import { claude } from "../claude.js";
import { github } from "../github.js";

export async function review(prNumber: number, env: Env): Promise<any> {
  const ai = claude(env);
  const gh = github(env);

  const pr = await gh.getPR(prNumber);
  if (!pr) return { error: "PR not found" };

  // Get changed files
  const files = await gh.listPRFiles(prNumber);
  const fileSummary = files.map((f: any) => ({
    path: f.filename,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    patch: f.patch?.slice(0, 3000),
  }));

  // Find linked issue
  const issueMatch = pr.body?.match(/Closes #(\d+)/);
  let issueContext = "";
  if (issueMatch) {
    const issue = await gh.getIssue(Number(issueMatch[1]));
    if (issue) issueContext = `\nLinked Issue #${issue.number}: ${issue.title}\n${issue.body?.slice(0, 1000)}`;
  }

  const reviewResult = await ai.askJson<{
    verdict: "approve" | "request_changes" | "comment";
    summary: string;
    findings: Array<{
      severity: "critical" | "warning" | "nit" | "praise";
      file: string;
      line?: number;
      comment: string;
    }>;
    securityConcerns: string[];
    testCoverage: string;
    suggestedTests: string[];
  }>(
    `You are a code reviewer for the Simple Wallet project.

Simple is a gasless dollar wallet for AI agents on Radius (chain 723487).
Key conventions:
- All addresses must be lowercase before processing
- Never hardcode secrets — use env vars or wrangler secrets
- Denylist blocks sends to SBC, EntryPoint, factory, zero address
- Every finding → GitHub issue
- Tests must pass: npx vitest run
- Commits reference issues: fix: description (#N)

Review for: correctness, security, performance, style, test coverage.
Be constructive. Approve if the fix is solid. Request changes only for real issues.
Respond with JSON only.`,
    `Review this PR:

Title: ${pr.title}
Body: ${pr.body?.slice(0, 2000)}
${issueContext}

Changed files:
${fileSummary.map((f: any) => `\n--- ${f.path} (${f.status}, +${f.additions}/-${f.deletions}) ---\n${f.patch ?? "(no patch)"}`).join("\n")}

Return JSON:
{
  "verdict": "approve|request_changes|comment",
  "summary": "one paragraph review summary",
  "findings": [
    { "severity": "critical|warning|nit|praise", "file": "path", "line": null, "comment": "finding" }
  ],
  "securityConcerns": ["concern if any"],
  "testCoverage": "assessment of test coverage",
  "suggestedTests": ["test to add if any"]
}`,
  );

  // Build review body
  const findings = reviewResult.findings
    .map((f) => {
      const icon = { critical: "🔴", warning: "🟡", nit: "💅", praise: "✅" }[f.severity];
      return `${icon} **${f.severity}** · \`${f.file}\`${f.line ? `:${f.line}` : ""}\n${f.comment}`;
    })
    .join("\n\n");

  const security = reviewResult.securityConcerns.length
    ? `\n### Security\n${reviewResult.securityConcerns.map((c) => `- ⚠️ ${c}`).join("\n")}`
    : "";

  const tests = reviewResult.suggestedTests.length
    ? `\n### Suggested Tests\n${reviewResult.suggestedTests.map((t) => `- [ ] ${t}`).join("\n")}`
    : "";

  const body = `## 🤖 Agent Review

${reviewResult.summary}

### Findings
${findings || "No specific findings."}
${security}

### Test Coverage
${reviewResult.testCoverage}
${tests}

---
*Reviewed by simple-agent.*`;

  // Map verdict to GitHub review event
  const eventMap: Record<string, "APPROVE" | "REQUEST_CHANGES" | "COMMENT"> = {
    approve: "APPROVE",
    request_changes: "REQUEST_CHANGES",
    comment: "COMMENT",
  };

  await gh.submitReview(prNumber, body, eventMap[reviewResult.verdict] ?? "COMMENT");
  await gh.removeLabel(prNumber, "agent:review");

  return {
    action: "review",
    pr: prNumber,
    verdict: reviewResult.verdict,
    findings: reviewResult.findings.length,
    security: reviewResult.securityConcerns.length,
  };
}
