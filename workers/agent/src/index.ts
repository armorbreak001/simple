/**
 * Simple Agent Worker — AI-powered development workflow
 *
 * Implements the agentic SDLC pattern (mfrancza/agentic-development-workflow)
 * adapted for Cloudflare Workers with Anthropic Claude.
 *
 * Pipeline: feedback → analyze → triage → groom → implement → review
 *
 * Triggers:
 *   1. GitHub webhook (issue/PR events, label changes)
 *   2. Cron (every 5 min — process unhandled reports)
 *   3. Manual: POST /run { action, target }
 */

import { Hono } from "hono";
import { claude } from "./claude.js";
import { github } from "./github.js";
import { analyze } from "./actions/analyze.js";
import { groom } from "./actions/groom.js";
import { implement } from "./actions/implement.js";
import { review } from "./actions/review.js";
import { fixChecks } from "./actions/fix-checks.js";

export type Env = {
  ANTHROPIC_API_KEY: string;
  GITHUB_TOKEN: string;
  WEBHOOK_SECRET: string;
  GITHUB_REPO: string;
  LIGHTHOUSE_URL: string;
  AGENT_NAME: string;
};

const app = new Hono<{ Bindings: Env }>();

// ── Health ──

app.get("/", (c) =>
  c.json({
    name: "simple-agent",
    description: "AI-powered development workflow for Simple Wallet",
    pipeline: ["analyze", "groom", "implement", "review", "fix-checks"],
    triggers: ["github-webhook", "cron", "manual"],
    labels: {
      "agent:groom": "Classify issue, add acceptance criteria, suggest fix approach",
      "agent:developer": "Create branch, implement fix, open PR",
      "agent:review": "Review PR changes, post review",
      "agent:fix-checks": "Diagnose CI failure, commit fixes",
    },
  }),
);

app.get("/health", (c) => c.json({ ok: true, ts: Date.now() }));

// ── GitHub Webhook ──

app.post("/webhook", async (c) => {
  const body = await c.req.text();
  const signature = c.req.header("X-Hub-Signature-256") ?? "";
  const event = c.req.header("X-GitHub-Event") ?? "";

  // Verify HMAC signature
  if (c.env.WEBHOOK_SECRET) {
    const valid = await verifyWebhook(body, signature, c.env.WEBHOOK_SECRET);
    if (!valid) return c.json({ error: "invalid signature" }, 401);
  }

  const payload = JSON.parse(body);
  const result = await handleWebhook(event, payload, c.env);
  return c.json(result);
});

// ── Manual trigger ──

app.post("/run", async (c) => {
  const { action, target } = await c.req.json<{ action: string; target?: string | number }>();

  switch (action) {
    case "analyze":
      return c.json(await analyze(c.env));
    case "groom":
      if (!target) return c.json({ error: "target issue number required" }, 400);
      return c.json(await groom(Number(target), c.env));
    case "implement":
      if (!target) return c.json({ error: "target issue number required" }, 400);
      return c.json(await implement(Number(target), c.env));
    case "review":
      if (!target) return c.json({ error: "target PR number required" }, 400);
      return c.json(await review(Number(target), c.env));
    case "fix-checks":
      if (!target) return c.json({ error: "target PR number required" }, 400);
      return c.json(await fixChecks(Number(target), c.env));
    default:
      return c.json({ error: `unknown action: ${action}` }, 400);
  }
});

// ── Webhook handler ──

async function handleWebhook(event: string, payload: any, env: Env): Promise<any> {
  const gh = github(env);

  // Issue labeled → dispatch agent action
  if (event === "issues" && payload.action === "labeled") {
    const label = payload.label?.name;
    const issue = payload.issue?.number;
    if (!label || !issue) return { skipped: "no label or issue" };

    if (label === "agent:groom") {
      return groom(issue, env);
    }
    if (label === "agent:developer") {
      return implement(issue, env);
    }
  }

  // PR labeled → dispatch review
  if (event === "pull_request" && payload.action === "labeled") {
    const label = payload.label?.name;
    const pr = payload.pull_request?.number;
    if (label === "agent:review" && pr) {
      return review(pr, env);
    }
  }

  // Check run completed (failed) → fix-checks
  if (event === "check_run" && payload.action === "completed") {
    const conclusion = payload.check_run?.conclusion;
    if (conclusion === "failure") {
      const prs = payload.check_run?.pull_requests ?? [];
      for (const pr of prs) {
        // Only fix agent-authored PRs
        const prData = await gh.getPR(pr.number);
        if (prData.head?.ref?.startsWith("agent/")) {
          return fixChecks(pr.number, env);
        }
      }
    }
  }

  // PR review submitted → respond if changes requested on agent PR
  if (event === "pull_request_review" && payload.action === "submitted") {
    const state = payload.review?.state;
    const pr = payload.pull_request?.number;
    const branch = payload.pull_request?.head?.ref;
    if (state === "changes_requested" && branch?.startsWith("agent/") && pr) {
      // Re-invoke implement with review feedback
      return implement(pr, env);
    }
  }

  return { skipped: `unhandled event: ${event}/${payload.action}` };
}

// ── Webhook HMAC verification ──

async function verifyWebhook(body: string, signature: string, secret: string): Promise<boolean> {
  if (!signature.startsWith("sha256=")) return false;
  const expected = signature.slice(7);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const actual = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return actual === expected;
}

// ── Export ──

export default {
  fetch: app.fetch,

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      analyze(env).then((result) => {
        console.log(`[agent] cron analyze: ${JSON.stringify(result)}`);
      }),
    );
  },
};
