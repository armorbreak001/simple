// Run test jobs for a slice of agents. Usage:
// npx tsx tests/swarm/test-batch.ts <agents-file> <start> <count>
import { readFileSync, writeFileSync, existsSync } from "fs";

const LIGHTHOUSE = "https://api.superdupersimple.com";
const DIRECTORY = "https://directory.superdupersimple.com";
const MCP = "https://mcp.superdupersimple.com";

interface Finding { endpoint: string; status: number; ok: boolean; latencyMs: number; detail: string; }

async function probe(url: string, opts?: RequestInit) {
  const t0 = Date.now();
  const res = await fetch(url, opts);
  const ms = Date.now() - t0;
  const text = await res.text();
  let body: any; try { body = JSON.parse(text); } catch { body = text; }
  return { res, body, ms };
}

const JOBS = [
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, body, ms } = await probe(`${LIGHTHOUSE}/health`);
    findings.push({ endpoint: "GET /health", status: res.status, ok: !!body.ok, latencyMs: ms, detail: body.ok ? `pool:${body.pool}` : "unhealthy" });
    const { res: r2, body: b2, ms: m2 } = await probe(`${DIRECTORY}/.well-known/directory.json`);
    findings.push({ endpoint: "GET /directory.json", status: r2.status, ok: r2.ok, latencyMs: m2, detail: b2.version ? `v${b2.version}` : "err" });
    return findings;
  },
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, body, ms } = await probe(`${LIGHTHOUSE}/balance/${eoa}`);
    findings.push({ endpoint: "GET /balance", status: res.status, ok: !!body.ok, latencyMs: ms, detail: body.displayTotal ?? "none" });
    const { res: r2, ms: m2 } = await probe(`${LIGHTHOUSE}/balance/0xinvalid`);
    findings.push({ endpoint: "GET /balance/invalid", status: r2.status, ok: r2.status === 400, latencyMs: m2, detail: r2.status === 400 ? "correct 400" : `wrong ${r2.status}` });
    return findings;
  },
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, ms } = await probe(`${LIGHTHOUSE}/skill`);
    findings.push({ endpoint: "GET /skill", status: res.status, ok: res.ok, latencyMs: ms, detail: res.ok ? "loads" : "fail" });
    const { res: r2, body: b2, ms: m2 } = await probe(`${LIGHTHOUSE}/openapi.json`);
    findings.push({ endpoint: "GET /openapi.json", status: r2.status, ok: !!(b2 as any).info, latencyMs: m2, detail: (b2 as any).info?.version ?? "fail" });
    return findings;
  },
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, body, ms } = await probe(`${LIGHTHOUSE}/send/prepare`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: eoa, to: eoa, amount: "0.0001" }) });
    findings.push({ endpoint: "POST /send/prepare", status: res.status, ok: !!(body as any).ok, latencyMs: ms, detail: (body as any).ok ? "prepared" : (body as any).reason ?? "fail" });
    return findings;
  },
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, body, ms } = await probe(`${DIRECTORY}/resolve/nonexistent-test-${Date.now()}`);
    findings.push({ endpoint: "GET /resolve/unknown", status: res.status, ok: res.status === 404, latencyMs: ms, detail: res.status === 404 ? "correct 404" : `wrong ${res.status}` });
    return findings;
  },
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, body, ms } = await probe(`${LIGHTHOUSE}/fund`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: eoa }) });
    findings.push({ endpoint: "POST /fund (dup)", status: res.status, ok: res.status === 409 || (body as any).reason === "already_funded" || res.status === 429, latencyMs: ms, detail: (body as any).reason ?? `${res.status}` });
    return findings;
  },
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, body, ms } = await probe(`${LIGHTHOUSE}/history/${eoa}`);
    findings.push({ endpoint: "GET /history", status: res.status, ok: res.ok, latencyMs: ms, detail: Array.isArray((body as any).transactions) ? `${(body as any).transactions.length} txs` : "err" });
    return findings;
  },
  async (eoa: string): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const { res, body, ms } = await probe(`${LIGHTHOUSE}/send/prepare`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: eoa, to: "0x0000000000000000000000000000000000000000", amount: "0.001" }) });
    findings.push({ endpoint: "POST /send to zero", status: res.status, ok: res.status === 400, latencyMs: ms, detail: res.status === 400 ? "correct deny" : `wrong ${res.status}: ${(body as any).reason}` });
    return findings;
  },
];

async function main() {
  const agentsFile = process.argv[2] ?? "/tmp/swarm-agents.json";
  const start = parseInt(process.argv[3] ?? "0", 10);
  const count = parseInt(process.argv[4] ?? "50", 10);
  const allAgents = JSON.parse(readFileSync(agentsFile, "utf8"));
  const batch = allAgents.slice(start, start + count);

  console.log(`Testing agents ${start}-${start + batch.length - 1}`);
  const allFindings: Finding[] = [];
  
  await Promise.all(batch.map(async (agent: any, i: number) => {
    const job = JOBS[(start + i) % JOBS.length];
    try {
      const findings = await job(agent.eoa);
      allFindings.push(...findings);
    } catch (e: any) {
      allFindings.push({ endpoint: "job_crash", status: 0, ok: false, latencyMs: 0, detail: e.message?.slice(0, 100) });
    }
  }));

  const ok = allFindings.filter(f => f.ok).length;
  const fail = allFindings.filter(f => !f.ok).length;
  const avgMs = Math.round(allFindings.reduce((s, f) => s + f.latencyMs, 0) / allFindings.length);
  console.log(`Results: ${ok} pass, ${fail} fail, avg ${avgMs}ms (${allFindings.length} probes)`);
  
  // Append to results file
  const outFile = `/tmp/swarm-results-${start}.json`;
  writeFileSync(outFile, JSON.stringify({ start, count: batch.length, ok, fail, avgMs, findings: allFindings }));
  console.log(`Saved → ${outFile}`);
  
  if (fail > 0) {
    const failures = allFindings.filter(f => !f.ok);
    console.log("Failures:");
    failures.forEach(f => console.log(`  ${f.endpoint}: ${f.detail}`));
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
