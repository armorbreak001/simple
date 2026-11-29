/**
 * FIX-CHECKS — Diagnose and fix CI failures on agent PRs.
 *
 * Triggered by: check_run failure on an agent/* branch
 *
 * 1. Read the failed check log
 * 2. Read the PR files
 * 3. Claude diagnoses the failure
 * 4. Commits a fix
 * 5. CI reruns automatically on push
 */

import type { Env } from "../index.js";
import { claude } from "../claude.js";
import { github } from "../github.js";

export async function fixChecks(prNumber: number, env: Env): Promise<any> {
  const ai = claude(env);
  const gh = github(env);

  const pr = await gh.getPR(prNumber);
  if (!pr) return { error: "PR not found" };

  // Get check runs for the PR head
  const checks = await gh.listCheckRuns(pr.head.sha);
  const failedChecks = checks?.check_runs?.filter((c: any) => c.conclusion === "failure") ?? [];

  if (failedChecks.length === 0) {
    return { action: "fix-checks", pr: prNumber, status: "no_failures" };
  }

  // Get the PR files for context
  const files = await gh.listPRFiles(prNumber);
  const filePaths = files.map((f: any) => f.filename);

  // Read the actual file contents from the PR branch
  const fileContents: Record<string, { content: string; sha: string }> = {};
  for (const path of filePaths.slice(0, 10)) {
    const file = await gh.getFile(path, pr.head.ref);
    if (file?.content) {
      fileContents[path] = { content: atob(file.content), sha: file.sha };
    }
  }

  const fix = await ai.askJson<{
    diagnosis: string;
    changes: Array<{ path: string; content: string }>;
    commitMessage: string;
    confidence: "high" | "medium" | "low";
  }>(
    `You are a CI debugging agent for the Simple Wallet project.

Diagnose the CI failure and produce a fix.
Return the COMPLETE file content for each modified file.
If you're not confident in the fix, set confidence to "low".
Respond with JSON only.`,
    `CI check failed on PR #${prNumber} (branch: ${pr.head.ref})

Failed checks:
${failedChecks.map((c: any) => `- ${c.name}: ${c.output?.summary?.slice(0, 500) ?? "no output"}`).join("\n")}

Current files on the branch:
${Object.entries(fileContents)
  .map(([path, { content }]) => `--- ${path} ---\n${content.slice(0, 3000)}`)
  .join("\n\n")}

Return JSON:
{
  "diagnosis": "what went wrong",
  "changes": [{ "path": "file.ts", "content": "full file content" }],
  "commitMessage": "fix: description",
  "confidence": "high|medium|low"
}`,
    { maxTokens: 8192 },
  );

  // If low confidence, just comment instead of pushing
  if (fix.confidence === "low") {
    await gh.commentOnIssue(prNumber, `## 🤖 CI Diagnosis (low confidence)

${fix.diagnosis}

I'm not confident enough to push a fix automatically. A human should review this.`);
    await gh.addLabels(prNumber, ["human-required"]);
    return { action: "fix-checks", pr: prNumber, status: "low_confidence", diagnosis: fix.diagnosis };
  }

  // Push the fix
  for (const change of fix.changes) {
    const existing = fileContents[change.path];
    await gh.createOrUpdateFile(
      change.path,
      fix.commitMessage,
      change.content,
      pr.head.ref,
      existing?.sha,
    );
  }

  return {
    action: "fix-checks",
    pr: prNumber,
    diagnosis: fix.diagnosis,
    filesFixed: fix.changes.map((c) => c.path),
    confidence: fix.confidence,
  };
}
