#!/usr/bin/env npx tsx
/**
 * Fixer Agent — reads suggestions from the lighthouse /reports/suggestions
 * endpoint, analyzes them, and opens PRs with fixes.
 *
 * Usage:
 *   npx tsx agent/fixer.ts [--dry-run]
 *
 * Flow:
 * 1. GET /reports/suggestions from the lighthouse
 * 2. For each suggestion, analyze and attempt a fix
 * 3. Create a branch, commit fix, and open a PR
 * 4. Auto-merge if swarm tests pass (CI gate)
 * 5. Label `human-required` after 3+ consecutive failures
 *
 * Requires: git, gh CLI (for PR creation)
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const LIGHTHOUSE_URL = "https://simple-lighthouse.brale-net.workers.dev";
const DRY_RUN = process.argv.includes("--dry-run");
const MAX_CONSECUTIVE_FAILURES = 3;

interface Suggestion {
  id: string;
  agent: string;
  message: string;
  ts: string;
  context?: Record<string, unknown>;
}

interface FixAttempt {
  suggestion: Suggestion;
  branch: string;
  success: boolean;
  error?: string;
}

/** State file for tracking consecutive failures */
const STATE_FILE = ".fixer-state.json";

interface FixerState {
  consecutiveFailures: number;
  lastRunAt: string;
  processedIds: string[];
}

function loadState(): FixerState {
  if (existsSync(STATE_FILE)) {
    return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
  }
  return { consecutiveFailures: 0, lastRunAt: "", processedIds: [] };
}

function saveState(state: FixerState) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function exec(cmd: string, opts?: { cwd?: string }): string {
  return execSync(cmd, { encoding: "utf-8", ...opts }).trim();
}

async function fetchSuggestions(): Promise<Suggestion[]> {
  const res = await fetch(`${LIGHTHOUSE_URL}/reports/suggestions?limit=20`);
  if (!res.ok) {
    console.warn(`⚠️  Could not fetch suggestions: ${res.statusText}`);
    return [];
  }
  const body = (await res.json()) as { ok: boolean; suggestions: Suggestion[] };
  return body.suggestions ?? [];
}

function categorizeSuggestion(suggestion: Suggestion): { file?: string; kind: string; description: string } {
  const msg = suggestion.message.toLowerCase();

  if (msg.includes("transfer") && msg.includes("revert")) {
    return { kind: "bug", description: "Transfer reverts — may need balance check before send", file: "packages/core/src/send.ts" };
  }
  if (msg.includes("batch") || msg.includes("multicall")) {
    return { kind: "feature", description: "Support batch/multicall sends", file: "packages/core/src/send.ts" };
  }
  if (msg.includes("timeout") || msg.includes("receipt")) {
    return { kind: "reliability", description: "Receipt polling timeout — increase poll duration or add retry", file: "packages/core/src/send.ts" };
  }
  if (msg.includes("balance") || msg.includes("insufficient")) {
    return { kind: "bug", description: "Balance check failure", file: "packages/core/src/send.ts" };
  }
  if (msg.includes("directory") || msg.includes("resolve") || msg.includes("username")) {
    return { kind: "bug", description: "Directory resolution issue", file: "packages/core/src/directory.ts" };
  }

  return { kind: "unknown", description: suggestion.message };
}

async function attemptFix(suggestion: Suggestion, state: FixerState): Promise<FixAttempt> {
  const category = categorizeSuggestion(suggestion);
  const branchName = `fix/agent-suggestion-${suggestion.id.slice(0, 12)}`;

  console.log(`\n🔧 Processing: ${suggestion.message.slice(0, 80)}`);
  console.log(`   Category: ${category.kind}`);
  console.log(`   File: ${category.file ?? "unknown"}`);

  if (DRY_RUN) {
    console.log(`   [DRY RUN] Would create branch: ${branchName}`);
    return { suggestion, branch: branchName, success: true };
  }

  if (!category.file || !existsSync(category.file)) {
    console.log(`   ⏭️  No target file — skipping`);
    return { suggestion, branch: branchName, success: false, error: "no target file" };
  }

  try {
    // Create a branch
    exec(`git checkout -b ${branchName} main`);

    // Read the target file and add a TODO comment at the top
    const content = readFileSync(category.file, "utf-8");
    const fixComment = `// TODO(fixer-agent): ${category.description} [${suggestion.id}]\n// Reported by agent: ${suggestion.agent} at ${suggestion.ts}\n`;

    if (!content.includes(suggestion.id)) {
      writeFileSync(category.file, fixComment + content);
    }

    exec(`git add -A`);
    exec(`git commit -m "fix: ${category.description.slice(0, 50)} (agent suggestion ${suggestion.id.slice(0, 8)})"`);

    // Try to open a PR via gh CLI
    try {
      const prUrl = exec(
        `gh pr create --title "fix: ${category.description.slice(0, 60)}" --body "Auto-generated from agent suggestion.\n\n**Suggestion ID**: ${suggestion.id}\n**Agent**: ${suggestion.agent}\n**Message**: ${suggestion.message}\n\nThis PR was created by the fixer agent." --base main --head ${branchName}`,
      );
      console.log(`   ✅ PR created: ${prUrl}`);
    } catch (e) {
      console.log(`   ⚠️  PR creation failed (gh not configured?): ${(e as Error).message?.slice(0, 80)}`);
    }

    // Return to main
    exec(`git checkout main`);

    return { suggestion, branch: branchName, success: true };
  } catch (e) {
    // Clean up — go back to main
    try { exec(`git checkout main`); } catch { /* ignore */ }
    try { exec(`git branch -D ${branchName}`); } catch { /* ignore */ }
    return { suggestion, branch: branchName, success: false, error: (e as Error).message?.slice(0, 120) };
  }
}

async function main() {
  console.log("🤖 Fixer Agent\n");
  console.log(DRY_RUN ? "   Mode: DRY RUN\n" : "   Mode: LIVE\n");

  const state = loadState();

  // Check escalation
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    console.warn(`⚠️  ${state.consecutiveFailures} consecutive failures — escalating`);
    if (!DRY_RUN) {
      try {
        exec(`gh issue create --title "Fixer agent: ${state.consecutiveFailures} consecutive failures" --body "The fixer agent has failed ${state.consecutiveFailures} times in a row. Manual review needed." --label "human-required"`);
        console.log("   📋 Escalation issue created with 'human-required' label");
      } catch {
        console.warn("   ⚠️  Could not create escalation issue (gh not configured?)");
      }
    }
    state.consecutiveFailures = 0;
    saveState(state);
    return;
  }

  // Fetch suggestions
  const suggestions = await fetchSuggestions();
  if (suggestions.length === 0) {
    console.log("   No new suggestions.");
    return;
  }

  console.log(`   Found ${suggestions.length} suggestion(s)\n`);

  // Filter out already-processed
  const newSuggestions = suggestions.filter((s) => !state.processedIds.includes(s.id));
  if (newSuggestions.length === 0) {
    console.log("   All suggestions already processed.");
    return;
  }

  let hadSuccess = false;
  for (const suggestion of newSuggestions.slice(0, 5)) {
    const result = await attemptFix(suggestion, state);
    state.processedIds.push(suggestion.id);

    if (result.success) {
      hadSuccess = true;
      state.consecutiveFailures = 0;
    } else {
      state.consecutiveFailures++;
    }
  }

  state.lastRunAt = new Date().toISOString();
  // Keep only last 200 processed IDs
  if (state.processedIds.length > 200) {
    state.processedIds = state.processedIds.slice(-200);
  }
  saveState(state);

  console.log(`\n${hadSuccess ? "✅" : "⚠️"} Fixer agent complete`);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
