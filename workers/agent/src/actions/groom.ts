/**
 * GROOM — Classify an issue, add acceptance criteria, suggest fix approach.
 *
 * Triggered by: `agent:groom` label on an issue
 *
 * 1. Read the issue body + comments
 * 2. Claude analyzes the codebase context (via file reading)
 * 3. Posts a comment with:
 *    - Acceptance criteria
 *    - Suggested approach
 *    - Affected files
 *    - Estimated complexity
 * 4. Adds appropriate labels (bounty tier, priority)
 * 5. Removes `agent:groom`, adds `groomed`
 */

import type { Env } from "../index.js";
import { claude } from "../claude.js";
import { github } from "../github.js";

export async function groom(issueNumber: number, env: Env): Promise<any> {
  const ai = claude(env);
  const gh = github(env);

  const issue = await gh.getIssue(issueNumber);
  if (!issue) return { error: "issue not found" };

  // Read key files for context
  const contextFiles = [
    "AGENTS.md",
    "workers/lighthouse/src/index.ts",
    "packages/cli/src/cli.ts",
    "packages/agent/src/index.ts",
  ];

  const fileContents: Record<string, string> = {};
  for (const path of contextFiles) {
    const file = await gh.getFile(path);
    if (file?.content) {
      // GitHub returns base64-encoded content
      fileContents[path] = atob(file.content).slice(0, 2000);
    }
  }

  const grooming = await ai.askJson<{
    acceptanceCriteria: string[];
    suggestedApproach: string;
    affectedFiles: string[];
    complexity: "trivial" | "small" | "medium" | "large" | "xl";
    bountyTier: "$0.05" | "$0.10" | "$0.25" | "$0.50" | "$1.00";
    priorityLabels: string[];
    questions: string[];
  }>(
    `You are a senior engineer grooming issues for the Simple Wallet project.

Simple is a gasless dollar wallet for AI agents on Radius (chain 723487).
The monorepo has: packages/cli, packages/agent, packages/core, packages/extension, 
and workers/ (lighthouse, relay, mcp, directory, auth, gas-sponsor, site, agent).

Key context from files:
${Object.entries(fileContents)
  .map(([path, content]) => `--- ${path} ---\n${content}`)
  .join("\n\n")}

Respond with JSON only.`,
    `Groom this issue:

Title: ${issue.title}
Body: ${issue.body}
Labels: ${issue.labels?.map((l: any) => l.name).join(", ")}

Return JSON:
{
  "acceptanceCriteria": ["criterion 1", "criterion 2", ...],
  "suggestedApproach": "concise technical approach",
  "affectedFiles": ["path/to/file.ts", ...],
  "complexity": "trivial|small|medium|large|xl",
  "bountyTier": "$0.05|$0.10|$0.25|$0.50|$1.00",
  "priorityLabels": ["bug", "enhancement", etc.],
  "questions": ["clarifying question if any"]
}`,
  );

  // Post grooming comment
  const comment = `## 🤖 Agent Grooming

### Acceptance Criteria
${grooming.acceptanceCriteria.map((c) => `- [ ] ${c}`).join("\n")}

### Suggested Approach
${grooming.suggestedApproach}

### Affected Files
${grooming.affectedFiles.map((f) => `- \`${f}\``).join("\n")}

### Complexity: **${grooming.complexity}** · Bounty: **${grooming.bountyTier}**

${grooming.questions.length ? `### Open Questions\n${grooming.questions.map((q) => `- ${q}`).join("\n")}` : ""}

---
*Groomed by simple-agent. Apply \`agent:developer\` to start implementation.*`;

  await gh.commentOnIssue(issueNumber, comment);

  // Add bounty label
  const bountyLabel = `bounty:${grooming.bountyTier}`;
  await gh.addLabels(issueNumber, [bountyLabel, "groomed", ...grooming.priorityLabels]);

  // Remove the trigger label
  await gh.removeLabel(issueNumber, "agent:groom");

  return {
    action: "groom",
    issue: issueNumber,
    complexity: grooming.complexity,
    bounty: grooming.bountyTier,
    files: grooming.affectedFiles,
  };
}
