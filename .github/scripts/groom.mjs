/**
 * GROOM — Deep review of an issue to suggest a concrete outcome.
 *
 * Triggered by: `agent:groom` label on an issue
 *
 * Two-tier:
 *   1. Haiku identifies which source files are relevant
 *   2. Sonnet reads the code and suggests a concrete outcome
 *
 * Posts a structured comment with root cause, fix approach,
 * pseudocode, acceptance criteria, and risks.
 */

import { Octokit } from "@octokit/rest";
import { fast, deep } from "./claude.mjs";

const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN });
const [owner, repo] = process.env.GITHUB_REPOSITORY.split("/");
const issueNumber = parseInt(process.env.ISSUE_NUMBER);

async function main() {
  console.log(`Grooming issue #${issueNumber}...`);

  // 1. Read the issue AND all comments
  const { data: issue } = await octokit.issues.get({ owner, repo, issue_number: issueNumber });
  console.log(`Issue: ${issue.title}`);

  const { data: comments } = await octokit.issues.listComments({ owner, repo, issue_number: issueNumber });
  // Filter out bot comments (previous agent runs) — only human comments matter for context
  const humanComments = comments.filter(c => !c.user?.login?.includes("[bot]") && !c.body?.startsWith("## 🔍"));
  const commentContext = humanComments
    .map(c => `@${c.user?.login} (${c.created_at}): ${c.body}`)
    .join("\n\n");
  console.log(`Comments: ${comments.length} total, ${humanComments.length} human`);

  // 2. Haiku: identify relevant files
  console.log("Tier 1: Identifying relevant files...");
  const { result: fileScan } = await fast(
    `You scan issue descriptions to find relevant source files in the Simple Wallet repo.
Structure: packages/cli/src/, packages/core/src/, packages/agent/src/, packages/extension/,
workers/ (lighthouse, relay, mcp, directory, auth, gas-sponsor, site, agent).
Return JSON: { "files": ["path/to/file.ts", ...] } (max 6 files)`,
    `Which files are relevant to this issue?\n\nTitle: ${issue.title}\nBody: ${issue.body?.slice(0, 2000)}\nLabels: ${issue.labels?.map(l => l.name).join(", ")}${commentContext ? `\n\nHuman comments (read these — they may redirect the approach):\n${commentContext.slice(0, 1000)}` : ""}`,
  );

  console.log(`Files identified: ${fileScan.files.join(", ")}`);

  // 3. Read those files from the repo
  const fileContents = {};
  for (const path of fileScan.files.slice(0, 6)) {
    try {
      const { data } = await octokit.repos.getContent({ owner, repo, path });
      if (data.content) {
        fileContents[path] = Buffer.from(data.content, "base64").toString().slice(0, 4000);
      }
    } catch { /* file not found, skip */ }
  }
  console.log(`Read ${Object.keys(fileContents).length} files`);

  // 4. Sonnet: deep analysis with code context
  console.log("Tier 2: Deep analysis...");
  const { result: outcome, response } = await deep(
    `You are a senior engineer reviewing an issue for Simple Wallet — gasless dollar wallets for AI agents on Radius (chain 723487).
Stack: TypeScript, Cloudflare Workers (Hono), vitest, ERC-4337 (smart accounts + paymaster).

Source code:
${Object.entries(fileContents).map(([p, c]) => `\n━━━ ${p} ━━━\n${c}`).join("\n")}

Analyze the issue and suggest a concrete outcome. Be specific about root cause, which files change, and include pseudocode for the fix.
Respond with JSON only.`,
    `Issue #${issueNumber}: ${issue.title}

${issue.body?.slice(0, 3000)}

Labels: ${issue.labels?.map(l => l.name).join(", ")}
${commentContext ? `\n## Human Comments (IMPORTANT — these override the original issue if they redirect the approach)\n${commentContext.slice(0, 2000)}` : ""}

Return JSON:
{
  "understanding": "restate the problem",
  "rootCause": "what causes this",
  "approach": "step-by-step fix approach",
  "affectedFiles": [{"path":"file.ts","change":"what changes"}],
  "pseudocode": "code sketch of the fix",
  "acceptanceCriteria": ["criterion 1", "criterion 2"],
  "risks": ["potential risk"],
  "confidence": "high|medium|low",
  "effort": "trivial|small|medium|large",
  "recommendation": "implement|needs_discussion|wont_fix|needs_more_info",
  "recommendationReason": "why this recommendation"
}`,
    { maxTokens: 8192 },
  );

  console.log(`Outcome: ${outcome.recommendation} (${outcome.confidence} confidence)`);

  // 5. Post the outcome as a comment
  const ci = { high: "🟢", medium: "🟡", low: "🔴" }[outcome.confidence];
  const ri = { implement: "✅", needs_discussion: "💬", wont_fix: "🚫", needs_more_info: "❓" }[outcome.recommendation];

  const comment = `## 🔍 Suggested Outcome

${ri} **${outcome.recommendation}** — ${outcome.recommendationReason}
${ci} Confidence: **${outcome.confidence}** · Effort: **${outcome.effort}**

### Understanding
${outcome.understanding}

### Root Cause
${outcome.rootCause}

### Fix Approach
${outcome.approach}

### Affected Files
${outcome.affectedFiles.map(f => `- \`${f.path}\` — ${f.change}`).join("\n")}

### Pseudocode
\`\`\`typescript
${outcome.pseudocode}
\`\`\`

### Acceptance Criteria
${outcome.acceptanceCriteria.map(c => `- [ ] ${c}`).join("\n")}

### Risks
${outcome.risks.map(r => `- ⚠️ ${r}`).join("\n")}

---
*Reviewed by simple-agent (${response.model}). Apply \`agent:developer\` to implement, or discuss in comments.*`;

  await octokit.issues.createComment({ owner, repo, issue_number: issueNumber, body: comment });
  console.log("Posted outcome comment");

  // 6. Update labels
  try { await octokit.issues.removeLabel({ owner, repo, issue_number: issueNumber, name: "agent:groom" }); } catch {}
  await octokit.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: ["groomed"] });
  if (outcome.recommendation === "implement" && outcome.confidence !== "low") {
    await octokit.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: ["ready"] });
  } else if (outcome.recommendation === "needs_discussion") {
    await octokit.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: ["needs-discussion"] });
  }

  console.log("Done.");
}

main().catch(e => { console.error(e); process.exit(1); });
