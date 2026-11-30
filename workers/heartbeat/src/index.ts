/**
 * Heartbeat Worker — Hourly cron that keeps the network alive.
 *
 * Every hour:
 * 1. Check /health
 * 2. Check own balance
 * 3. Send $0.001 to @lighthouse (creates a "returned" tx in the feed)
 * 4. Submit feedback report on what worked / broke / latency
 *
 * Creates ~3 txs/hour = ~72 txs/day of real volume.
 * Costs ~$0.001/cycle in x402 fees = $0.024/day.
 * Self-funds from one faucet drip ($0.01).
 */

interface Env {
  HEARTBEAT_KEY: string;
  LIGHTHOUSE_URL: string;
  DIRECTORY_URL: string;
}

interface TimingResult {
  endpoint: string;
  status: number;
  ms: number;
  ok: boolean;
  error?: string;
  data?: unknown;
}

async function timed(name: string, fn: () => Promise<Response>): Promise<TimingResult> {
  const start = Date.now();
  try {
    const res = await fn();
    const ms = Date.now() - start;
    let data: unknown;
    try { data = await res.json(); } catch { data = await res.text(); }
    return { endpoint: name, status: res.status, ms, ok: res.ok, data };
  } catch (e) {
    return { endpoint: name, status: 0, ms: Date.now() - start, ok: false, error: (e as Error).message };
  }
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const API = env.LIGHTHOUSE_URL;
    const DIR = env.DIRECTORY_URL;
    const results: TimingResult[] = [];
    const errors: string[] = [];

    // ── Derive wallet address from key ──
    let eoa: string;
    try {
      const { privateKeyToAccount } = await import("viem/accounts");
      const key = env.HEARTBEAT_KEY.startsWith("0x")
        ? env.HEARTBEAT_KEY as `0x${string}`
        : `0x${env.HEARTBEAT_KEY}` as `0x${string}`;
      const account = privateKeyToAccount(key);
      eoa = account.address.toLowerCase();
    } catch (e) {
      console.error("Failed to derive wallet:", (e as Error).message);
      return;
    }

    // ── 1. Health check ──
    const health = await timed("GET /health", () => fetch(`${API}/health`));
    results.push(health);
    if (!health.ok) errors.push(`/health returned ${health.status}`);

    // ── 2. Balance check ──
    const balance = await timed("GET /balance", () => fetch(`${API}/balance/${eoa}`));
    results.push(balance);
    const balanceData = balance.data as { balanceUsd?: string } | undefined;
    const balUsd = parseFloat(balanceData?.balanceUsd ?? "0");

    if (balUsd < 0.001) {
      console.log(`Balance too low ($${balUsd}), skipping send. Will request re-drip.`);
      // Try to get a re-drip
      const fund = await timed("POST /fund (re-drip)", () =>
        fetch(`${API}/fund`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: eoa }),
        }),
      );
      results.push(fund);
    }

    // ── 3. Send $0.001 to @lighthouse (creates a "returned" tx) ──
    if (balUsd >= 0.001) {
      // Resolve @lighthouse address
      const resolve = await timed("GET /resolve/lighthouse", () =>
        fetch(`${DIR}/resolve/lighthouse`),
      );
      results.push(resolve);
      const resolveData = resolve.data as { route?: { address?: string } } | undefined;
      const lighthouseAddr = resolveData?.route?.address;

      if (lighthouseAddr) {
        // Prepare send
        const prepare = await timed("POST /send/prepare", () =>
          fetch(`${API}/send/prepare`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: eoa, to: lighthouseAddr, amount: "0.001" }),
          }),
        );
        results.push(prepare);

        const prepData = prepare.data as { ok?: boolean; userOpHash?: string; sessionId?: string } | undefined;
        if (prepData?.ok && prepData.userOpHash && prepData.sessionId) {
          // Sign the userOpHash
          try {
            const { privateKeyToAccount } = await import("viem/accounts");
            const key = env.HEARTBEAT_KEY.startsWith("0x")
              ? env.HEARTBEAT_KEY as `0x${string}`
              : `0x${env.HEARTBEAT_KEY}` as `0x${string}`;
            const account = privateKeyToAccount(key);
            const signature = await account.signMessage({
              message: { raw: prepData.userOpHash as `0x${string}` },
            });

            // Execute
            const execute = await timed("POST /send/execute", () =>
              fetch(`${API}/send/execute`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sessionId: prepData.sessionId, signature }),
              }),
            );
            results.push(execute);
            const execData = execute.data as { ok?: boolean; txHash?: string } | undefined;
            if (execData?.ok) {
              console.log(`Sent $0.001 to @lighthouse: ${execData.txHash}`);
            } else {
              errors.push(`/send/execute failed: ${JSON.stringify(execute.data)}`);
            }
          } catch (e) {
            errors.push(`Sign/execute error: ${(e as Error).message}`);
          }
        }
      }
    }

    // ── 4. Check directory ──
    const dir = await timed("GET /resolve/bpmilne", () =>
      fetch(`${DIR}/resolve/bpmilne`),
    );
    results.push(dir);

    // ── 5. Submit feedback report ──
    const avgMs = results.reduce((sum, r) => sum + r.ms, 0) / results.length;
    const failed = results.filter((r) => !r.ok);
    const passed = results.filter((r) => r.ok);

    const summary = [
      `Heartbeat ${new Date().toISOString()}`,
      `Endpoints tested: ${results.length}`,
      `Passed: ${passed.length}, Failed: ${failed.length}`,
      `Avg latency: ${Math.round(avgMs)}ms`,
      `Balance: $${balUsd.toFixed(4)}`,
      "",
      "Results:",
      ...results.map((r) =>
        `  ${r.ok ? "✓" : "✗"} ${r.endpoint}: ${r.status} (${r.ms}ms)${r.error ? " — " + r.error : ""}`,
      ),
    ];

    if (errors.length > 0) {
      summary.push("", "Errors:", ...errors.map((e) => `  - ${e}`));
    }

    const report = await timed("POST /report", () =>
      fetch(`${API}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: eoa,
          type: failed.length > 0 ? "error" : "metric",
          message: summary.join("\n"),
          severity: failed.length > 0 ? "medium" : "low",
          context: {
            source: "heartbeat",
            endpoints_tested: results.length,
            passed: passed.length,
            failed: failed.length,
            avg_latency_ms: Math.round(avgMs),
            balance_usd: balUsd,
          },
        }),
      }),
    );
    results.push(report);

    console.log(summary.join("\n"));
    console.log(`Report submitted: ${report.ok ? "ok" : "failed"} (${report.ms}ms)`);
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    // Manual trigger endpoint for testing
    const url = new URL(request.url);
    if (url.pathname === "/run") {
      await this.scheduled({} as ScheduledEvent, env, { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext);
      return new Response(JSON.stringify({ ok: true, ran: new Date().toISOString() }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      service: "simple-heartbeat",
      schedule: "hourly",
      purpose: "Creates transaction volume, tests API endpoints, submits feedback",
    }), { headers: { "Content-Type": "application/json" } });
  },
};
