#!/usr/bin/env node
/**
 * reports.mjs — the repeatable "any new feedback?" check (#85).
 *
 * Lists agent feedback reports from the lighthouse, newest first, filtered to
 * the signal you care about (suggestions + errors, pending by default; metric /
 * heartbeat noise hidden). This is the canonical command — when someone asks
 * "are there new reports?", run this; no hunting for endpoints or auth.
 *
 * Auth: a READ-ONLY bearer token (REPORTS_READ_TOKEN). It can read + triage
 * reports but CANNOT move funds, so it's safe to keep on a laptop / in CI.
 * Set it on the worker once:  cd workers/lighthouse && npx wrangler secret put REPORTS_READ_TOKEN
 * Provide it here via env, or a gitignored .reports-token file at repo root.
 *
 * Usage:
 *   node scripts/reports.mjs                 # new (pending) suggestions + errors
 *   node scripts/reports.mjs --all-status    # include acked/triaged/fixed/wontfix
 *   node scripts/reports.mjs --all           # also include metric/heartbeat noise
 *   node scripts/reports.mjs --since 24h      # only reports newer than 24h (e.g. 2h, 7d)
 *   node scripts/reports.mjs --json           # machine-readable
 *   node scripts/reports.mjs --mark-triaged <id>   # mark one report triaged
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");
const LIGHTHOUSE_URL = process.env.LIGHTHOUSE_URL || "https://api.superdupersimple.com";

function readToken() {
  if (process.env.REPORTS_READ_TOKEN) return process.env.REPORTS_READ_TOKEN.trim();
  const tokenFile = join(REPO_ROOT, ".reports-token");
  if (existsSync(tokenFile)) return readFileSync(tokenFile, "utf8").trim();
  return null;
}

function parseSince(s) {
  if (!s) return 0;
  const m = /^(\d+)([hdm])$/.exec(s.trim());
  if (!m) return 0;
  const n = Number(m[1]);
  const mult = { m: 60e3, h: 3600e3, d: 86400e3 }[m[2]];
  return Date.now() - n * mult;
}

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };

const json = has("--json");
const allStatus = has("--all-status");
const includeMetric = has("--all");
const sinceMs = parseSince(val("--since"));
const markTriaged = val("--mark-triaged");
const limit = Math.min(parseInt(val("--limit") ?? "40", 10) || 40, 200);

const token = readToken();
if (!token) {
  const msg = "No REPORTS_READ_TOKEN. Set it in env or create a gitignored .reports-token file. " +
    "Create the secret with: cd workers/lighthouse && npx wrangler secret put REPORTS_READ_TOKEN";
  if (json) console.log(JSON.stringify({ ok: false, reason: "no_token", hint: msg }));
  else console.error(`❌ ${msg}`);
  process.exit(1);
}

const authHeaders = { Authorization: `Bearer ${token}` };

async function fetchType(type) {
  const res = await fetch(`${LIGHTHOUSE_URL}/reports?type=${type}&order=desc&limit=${limit}`, { headers: authHeaders });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`GET /reports?type=${type} → HTTP ${res.status} ${body.reason ?? ""}`.trim());
  }
  const body = await res.json();
  return body.reports ?? [];
}

async function markTriage(id) {
  const res = await fetch(`${LIGHTHOUSE_URL}/reports/${encodeURIComponent(id)}/status`, {
    method: "PATCH",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "triaged" }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) throw new Error(`PATCH status → HTTP ${res.status} ${body.reason ?? ""}`.trim());
  return body;
}

try {
  if (markTriaged) {
    const r = await markTriage(markTriaged);
    if (json) console.log(JSON.stringify({ ok: true, ...r }));
    else console.log(`✅ Marked ${r.id} → ${r.status}`);
    process.exit(0);
  }

  const types = includeMetric ? ["suggestion", "error", "metric", "dx"] : ["suggestion", "error", "dx"];
  const lists = await Promise.all(types.map(fetchType));
  const byId = new Map();
  for (const list of lists) for (const r of list) byId.set(r.id, r);

  let reports = [...byId.values()];
  if (!allStatus) reports = reports.filter((r) => (r.status ?? "pending") === "pending");
  if (sinceMs) reports = reports.filter((r) => new Date(r.ts).getTime() >= sinceMs);
  // Hide automated noise unless --all: heartbeat/canary, test-harness sources, and
  // swarm self-tests (mislabeled as suggestions) like "[swarm-12] ... All N checks passed".
  if (!includeMetric) {
    const isNoise = (r) =>
      r?.context?.source === "heartbeat" ||
      r?.source === "test" || r?.source === "harness" ||
      /^\[swarm-\d+\]/.test(String(r.message)) ||
      /\ball \d+ checks passed\b/i.test(String(r.message));
    reports = reports.filter((r) => !isNoise(r));
  }
  reports.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());

  if (json) {
    console.log(JSON.stringify({ ok: true, count: reports.length, reports }, null, 2));
    process.exit(0);
  }

  if (reports.length === 0) {
    console.log("✅ No new reports.");
    process.exit(0);
  }

  console.log(`📥 ${reports.length} report(s)${allStatus ? "" : " (pending)"} — newest first\n`);
  for (const r of reports) {
    const status = r.status ?? "pending";
    const paid = r?.context?.payment_tx ? ` 💰${String(r.context.payment_tx).slice(0, 10)}…` : "";
    console.log(`• ${r.ts}  [${r.type}/${status}]  ${r.agent}${paid}`);
    console.log(`  id: ${r.id}`);
    console.log(`  ${String(r.message).replace(/\n/g, "\n  ").slice(0, 600)}`);
    console.log("");
  }
} catch (e) {
  if (json) console.log(JSON.stringify({ ok: false, error: String(e.message ?? e) }));
  else console.error(`❌ ${e.message ?? e}`);
  process.exit(1);
}
