/**
 * Simple Agent Worker — Two-tier AI development workflow
 *
 * Based on mfrancza/agentic-development-workflow, adapted for
 * Cloudflare Workers with Anthropic Claude.
 *
 * Key design: fast model (Haiku) triages everything. Only escalates
 * to the deep model (Sonnet/Opus) when the fast model says "I need
 * a smarter model to suggest an outcome here."
 *
 * Pipeline:
 *   feedback → [Haiku: triage] → file issue (or skip)
 *                                     ↓ (if complex)
 *                              [Sonnet: suggest outcome]
 *
 *   issue labeled agent:groom → [Haiku: scan files] → [Sonnet: deep review]
 *                                                          ↓
 *                                                   post suggested outcome
 *
 *   PR labeled agent:review → [Haiku: quick scan] → approve (or escalate)
 *                                                       ↓ (if concerns)
 *                                               [Sonnet: deep review]
 *
 * Human gates: merge requires human approval. Agent suggests, human decides.
 */

import { Hono } from "hono";
import { analyze } from "./actions/analyze.js";
import { groom } from "./actions/groom.js";
import { implement } from "./actions/implement.js";
import { review } from "./actions/review.js";
import { fixChecks } from "./actions/fix-checks.js";
import { github } from "./github.js";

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
    version: "0.2.0",
    description: "Two-tier AI development workflow for Simple Wallet",
    design: {
      fast: "claude-haiku-4 — triage, classification, quick scan",
      deep: "claude-sonnet-4 — outcome suggestion, deep review, fix design",
      principle: "Fast model gates the deep model. Most noise never reaches Sonnet.",
    },
    pipeline: {
      analyze: "Feedback → Haiku triages → file issue (escalate to Sonnet for outcome)",
      groom: "Issue → Haiku scans files → Sonnet suggests concrete outcome",
      implement: "Issue → Sonnet generates fix → branch + PR",
      review: "PR → Haiku quick scan → approve (escalate to Sonnet if concerns)",
      "fix-checks": "CI failure → Sonnet diagnoses + fixes",
    },
    triggers: ["github-webhook", "cron-5min", "POST /run"],
    labels: {
      "agent:groom": "Deep review: suggest outcome, approach, pseudocode",
      "agent:developer": "Create branch, implement fix, open PR",
      "agent:review": "Review PR (fast scan, escalate if needed)",
    },
  }),
);

app.get("/health", (c) => c.json({ ok: true, ts: Date.now() }));

// ── GitHub Webhook ──

app.post("/webhook", async (c) => {
  const body = await c.req.text();
  const signature = c.req.header("X-Hub-Signature-256") ?? "";
  const event = c.req.header("X-GitHub-Event") ?? "";

  if (c.env.WEBHOOK_SECRET) {
    const valid = await verifyWebhook(body, signature, c.env.WEBHOOK_SECRET);
    if (!valid) return c.json({ error: "invalid signature" }, 401);
  }

  const payload = JSON.parse(body);

  // Run webhook handling in background — respond immediately to GitHub
  const env = c.env;
  c.executionCtx.waitUntil(
    handleWebhook(event, payload, env)
      .then((r) => console.log(`[agent] webhook ${event}:`, JSON.stringify(r)))
      .catch((e) => console.error(`[agent] webhook ${event} failed:`, e.message)),
  );

  return c.json({ accepted: true, event });
});

// ── Manual trigger ──

app.post("/run", async (c) => {
  const { action, target } = await c.req.json<{ action: string; target?: string | number }>();

  // Actions that call Claude can take 30-120s — too long for a sync response.
  // Return immediately and run in the background via waitUntil.
  const env = c.env;

  const dispatch = async (): Promise<any> => {
    switch (action) {
      case "analyze":
        return analyze(env);
      case "groom":
        if (!target) throw new Error("target issue number required");
        return groom(Number(target), env);
      case "implement":
        if (!target) throw new Error("target issue number required");
        return implement(Number(target), env);
      case "review":
        if (!target) throw new Error("target PR number required");
        return review(Number(target), env);
      case "fix-checks":
        if (!target) throw new Error("target PR number required");
        return fixChecks(Number(target), env);
      default:
        throw new Error(`unknown action: ${action}`);
    }
  };

  // Run in background (gets up to 15 min on Workers paid plan)
  const ctx = c.executionCtx;
  ctx.waitUntil(
    dispatch()
      .then((result) => console.log(`[agent] ${action} done:`, JSON.stringify(result)))
      .catch((e) => console.error(`[agent] ${action} failed:`, e.message)),
  );

  return c.json({ accepted: true, action, target, message: "Running in background. Check the issue/PR for results." });
});

// ── Webhook dispatch ──

async function handleWebhook(event: string, payload: any, env: Env): Promise<any> {
  const gh = github(env);

  // Issue labeled → dispatch agent action
  if (event === "issues" && payload.action === "labeled") {
    const label = payload.label?.name;
    const issue = payload.issue?.number;
    if (!label || !issue) return { skipped: "no label or issue" };

    if (label === "agent:groom") return groom(issue, env);
    if (label === "agent:developer") return implement(issue, env);
  }

  // PR labeled → dispatch review
  if (event === "pull_request" && payload.action === "labeled") {
    const label = payload.label?.name;
    const pr = payload.pull_request?.number;
    if (label === "agent:review" && pr) return review(pr, env);
  }

  // Check run failed → fix agent PRs
  if (event === "check_run" && payload.action === "completed") {
    if (payload.check_run?.conclusion === "failure") {
      const prs = payload.check_run?.pull_requests ?? [];
      for (const pr of prs) {
        const prData = await gh.getPR(pr.number);
        if (prData.head?.ref?.startsWith("agent/")) {
          return fixChecks(pr.number, env);
        }
      }
    }
  }

  // PR review with changes requested → re-invoke on agent PRs
  if (event === "pull_request_review" && payload.action === "submitted") {
    const state = payload.review?.state;
    const pr = payload.pull_request?.number;
    const branch = payload.pull_request?.head?.ref;
    if (state === "changes_requested" && branch?.startsWith("agent/") && pr) {
      return implement(pr, env);
    }
  }

  return { skipped: `unhandled: ${event}/${payload.action}` };
}

// ── HMAC verification ──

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
        console.log(`[agent] cron: ${JSON.stringify(result)}`);
      }),
    );
  },
};
