/**
 * simple verify <url> [--json]
 *
 * Validate that a /report-compatible endpoint round-trips the standard schema.
 * Submits a harmless test report and checks the response shape — so an implementer
 * building the feedback loop can prove their endpoint works before wiring up agents. (#95)
 *
 * Verdicts:
 *   pass     — 2xx + { ok:true, id|reportId }  (round-trip works)
 *   gated    — 402  (x402 payment gate active; reachable + protected — not paid)
 *   rejected — 4xx + { reason }  (endpoint validates input; our probe was declined)
 *   fail     — unreachable, non-JSON, or 5xx
 */
import { parseArgs } from "node:util";
import { resolveStore, loadCredentials } from "../store.js";
import { fail, succeed } from "../output.js";

export async function verify(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
  simple verify <url> [options]

  Check that a /report-compatible endpoint round-trips the standard schema.
  Submits a harmless test report and inspects the response — no wallet required.

  ARGUMENTS
    <url>   Report endpoint or base URL (e.g. https://api.example.com or .../report)

  OPTIONS
    --store <path>  Use this wallet's EOA as the probe's agent (optional)
    --json          Machine-readable JSON output

  EXAMPLES
    simple verify https://api.superdupersimple.com
    simple verify https://my-product.example.com/report --json
`);
    return;
  }

  const { values, positionals } = parseArgs({
    args,
    options: { store: { type: "string" }, json: { type: "boolean" } },
    allowPositionals: true,
    strict: false,
  });
  const json = !!values.json;

  let url = positionals[0];
  if (!url) {
    fail(json, "Usage: simple verify <url>  (e.g. https://api.example.com or .../report)");
    return;
  }
  if (!/^https?:\/\//.test(url)) url = `https://${url}`;
  // Accept either a full /report URL or a base URL — normalize to the endpoint.
  if (!/\/report\/?$/.test(url)) url = `${url.replace(/\/$/, "")}/report`;

  // Use the wallet's EOA if present (so the probe looks like a real agent); otherwise a
  // well-formed placeholder address — the endpoint should accept any valid 0x address.
  const creds = loadCredentials(resolveStore(args));
  const agent = creds?.eoa ?? "0x000000000000000000000000000000000000dEaD";

  const probe = {
    agent,
    type: "metric",
    message: `[simple verify] round-trip schema test ${new Date().toISOString()}`,
    context: { source: "simple-verify" },
  };

  if (!json) console.log(`🔎 Verifying ${url} ...\n`);

  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(probe),
    });
  } catch (err) {
    fail(json, `unreachable: ${err instanceof Error ? err.message : String(err)}`, { url, verdict: "fail" });
    return;
  }
  const latencyMs = Date.now() - t0;

  const text = await res.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* non-JSON */ }

  const base: Record<string, unknown> = { url, status: res.status, latencyMs };

  // x402 gate → reachable + protected (we don't pay during verify)
  if (res.status === 402) {
    const result = { ...base, verdict: "gated", note: "x402 payment gate active ($0.001) — reachable and spam-protected. Round-trip not completed (unpaid)." };
    if (json) { succeed(json, { ok: true, ...result }); return; }
    console.log("✅ GATED — endpoint is reachable and protected by an x402 payment gate.");
    console.log(`   status ${res.status} · ${latencyMs}ms · ${url}`);
    console.log("   The gate is good anti-spam. Fund a wallet and use 'simple report' to complete a paid round-trip.");
    return;
  }

  const reportId = (body.id ?? body.reportId) as string | undefined;
  if (res.ok && body.ok === true && reportId) {
    const result = { ...base, verdict: "pass", reportId };
    if (json) { succeed(json, { ok: true, ...result }); return; }
    console.log("✅ PASS — endpoint round-trips the standard report schema.");
    console.log(`   status ${res.status} · ${latencyMs}ms · id ${reportId}`);
    return;
  }

  if (!res.ok && typeof body.reason === "string") {
    const result = { ...base, verdict: "rejected", reason: body.reason, valid_types: body.valid_types, hint: body.hint };
    // The endpoint validated input and returned a structured error — that's a working
    // contract, just not an accepted probe (e.g. it requires a signature). Report it as-is.
    if (json) { succeed(json, { ok: true, ...result }); return; }
    console.log("⚠️  REJECTED — endpoint validates input and returned a structured error.");
    console.log(`   status ${res.status} · ${latencyMs}ms · reason "${body.reason}"`);
    if (body.hint) console.log(`   hint: ${body.hint}`);
    if (Array.isArray(body.valid_types)) console.log(`   valid types: ${(body.valid_types as string[]).join(", ")}`);
    console.log("   (A structured error is a healthy contract — it tells the client how to fix the request.)");
    return;
  }

  // Anything else: unexpected status / non-JSON / 5xx → fail
  fail(json, `unexpected response (HTTP ${res.status})${text ? `: ${text.slice(0, 200)}` : ""}`, { ...base, verdict: "fail" });
}
