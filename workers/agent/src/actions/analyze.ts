/**
 * ANALYZE — Process unhandled feedback reports from the lighthouse.
 *
 * Cron-triggered every 5 minutes:
 * 1. Fetch recent reports from lighthouse
 * 2. Claude classifies each: severity, category, duplicate check
 * 3. If warranted: file a GitHub issue
 * 4. If trivial/duplicate: skip and log
 */

import type { Env } from "../index.js";
import { claude } from "../claude.js";
import { github } from "../github.js";

interface AnalyzeResult {
  action: string;
  processed: number;
  filed: number;
  skipped: number;
  issues: Array<{ number: number; title: string }>;
}

export async function analyze(env: Env): Promise<AnalyzeResult> {
  const ai = claude(env);
  const gh = github(env);
  const result: AnalyzeResult = { action: "analyze", processed: 0, filed: 0, skipped: 0, issues: [] };

  try {
    // Fetch recent reports from lighthouse (admin-signed endpoint)
    // For now, we'll scan open issues to avoid needing admin signing
    // TODO: Use signed /reports endpoint when agent has admin key
    const existingIssues = await gh.listIssues("labels=bug,enhancement,feedback&per_page=50");
    const existingTitles = new Set(existingIssues.map((i: any) => i.title.toLowerCase()));

    // Fetch unprocessed reports from lighthouse
    const reportsResp = await fetch(`${env.LIGHTHOUSE_URL}/reports/pending`, {
      headers: { "X-Agent-Name": env.AGENT_NAME },
    }).catch(() => null);

    if (!reportsResp?.ok) {
      // No pending reports endpoint yet — try cron-based approach
      // Check if there are reports we haven't seen by checking a known KV marker
      return { ...result, action: "analyze:no_pending_endpoint" };
    }

    const reports = (await reportsResp.json()) as any[];
    if (!reports?.length) return { ...result, action: "analyze:empty" };

    for (const report of reports.slice(0, 10)) {
      result.processed++;

      // Ask Claude to classify the report
      const classification = await ai.askJson<{
        severity: "critical" | "high" | "medium" | "low" | "noise";
        category: "bug" | "enhancement" | "security" | "documentation" | "noise";
        title: string;
        isDuplicate: boolean;
        duplicateOf?: string;
        body: string;
        labels: string[];
        shouldFile: boolean;
        reason: string;
      }>(
        `You are a triage agent for the Simple Wallet project — gasless dollar wallets for AI agents on Radius (chain 723487).

Your job is to classify feedback reports and decide whether to file a GitHub issue.

Existing open issues (check for duplicates):
${existingIssues.map((i: any) => `- #${i.number}: ${i.title}`).join("\n")}

Respond with JSON only. No markdown, no explanation.`,
        `Classify this feedback report:

Agent: ${report.agent}
Type: ${report.type}
Message: ${report.message}
Timestamp: ${report.timestamp}

Return JSON:
{
  "severity": "critical|high|medium|low|noise",
  "category": "bug|enhancement|security|documentation|noise",
  "title": "concise issue title",
  "isDuplicate": boolean,
  "duplicateOf": "existing issue title if duplicate",
  "body": "structured issue body with reproduction steps, expected behavior, actual behavior",
  "labels": ["bug", "enhancement", etc.],
  "shouldFile": boolean,
  "reason": "why file or skip"
}`,
      );

      if (!classification.shouldFile || classification.severity === "noise") {
        result.skipped++;
        continue;
      }

      // Check for duplicate by title similarity
      if (existingTitles.has(classification.title.toLowerCase())) {
        result.skipped++;
        continue;
      }

      // File the issue
      const body = `${classification.body}

---
*Filed automatically by simple-agent from feedback report.*
*Agent: \`${report.agent?.slice(0, 10)}...\`*
*Severity: ${classification.severity}*
*Category: ${classification.category}*
*Reason: ${classification.reason}*`;

      const issue = await gh.createIssue(classification.title, body, classification.labels);
      result.filed++;
      result.issues.push({ number: issue.number, title: classification.title });
      existingTitles.add(classification.title.toLowerCase());

      // Auto-label for grooming if it's a bug with enough detail
      if (classification.severity === "critical" || classification.severity === "high") {
        await gh.addLabels(issue.number, ["agent:groom"]);
      }
    }
  } catch (e: any) {
    return { ...result, action: `analyze:error`, error: e.message } as any;
  }

  return result;
}
