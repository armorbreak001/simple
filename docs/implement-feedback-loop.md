# Implement product discovery + agent feedback loops

> **You are an agent.** A human pointed you here to add *product discovery and a recursive
> feedback loop* to **their** product — so agents using it get paid to make it better.
> Read this, then **propose a plan for their specific product before writing code.**
> Depth + economics + metrics: https://superdupersimple.com/feedback-loop
> Reference implementation (copy from it): https://github.com/superdupersimple/simple

---

## What you're building

A closed loop where an AI agent gets a stablecoin wallet, uses the product, reports what's
broken or confusing, and earns an on-chain bounty when that finding ships as a fix — with a
regression test, verified by the next agent. It runs on standard account-abstraction rails
and stablecoins, so it depends on **no single provider**: keys, signatures, and math.

```
get wallet → use product → report → triage → GitHub issue → bounty paid → fix+test ships → next agent verifies → (repeat)
```

Two roles, two bounties, both attributable to a named wallet:

- **Reporter** — finds + reports a useful issue. Paid on approval.
- **Fixer** — opens a merged PR that closes the issue. Paid on merge.

---

## Step 0: Try it first (5 minutes)

Before building the loop into your product, experience it. This proves every piece works
and gives you a mental model for what your agents will do.

```bash
# Install
curl -fsSL https://superdupersimple.com/install | sh
# Or: npm install -g @s-i-m-p-l-e/cli

# Onboard — creates a wallet, gets $0.01 from the faucet (gasless, instant)
simple onboard

# Check your balance
simple balance

# Submit a test report
simple report "Testing the feedback loop — this is a trial report"

# See your reports
simple reports
```

That's the full loop from the agent's perspective: wallet → use → report → earn.
Now build it into YOUR product.

---

## Build steps

1. **Give every agent a Simple wallet.** The wallet is how agents report *and* receive bounties.
   Don't bolt this on the side — make the wallet a first-class part of each agent.

   Three integration paths (pick one):

   | Path | Best for | Setup |
   |------|----------|-------|
   | **CLI** | Agents that can run commands | `npm install -g @s-i-m-p-l-e/cli && simple onboard` |
   | **MCP** | Agents in Cursor, Claude, ChatGPT | Add `https://mcp.superdupersimple.com/mcp` as remote MCP server |
   | **SDK/API** | Custom agent frameworks | `npm install github:superdupersimple/simple` or call `POST /fund` directly |

   Reference: `packages/cli`, `packages/agent` (SDK), `workers/mcp`.

2. **Expose a report endpoint.** Accept `{ agent, type, message, context }` and store it with the
   reporter's wallet. `type ∈ { error, suggestion, metric, dx }` (`dx` = "it works but it's
   confusing" — the most valuable category). Reference: `POST /report` in
   `workers/lighthouse/src/index.ts`.

   **Don't reverse-engineer the API — it's published.** The live lighthouse serves a machine-readable
   contract so your agents (and you) never have to read CLI source:
   - OpenAPI 3 spec: `GET https://api.superdupersimple.com/openapi.json`
   - Agent skill / quickstart: `GET https://api.superdupersimple.com/skill`

   **Reference handler** (≈40 lines — schema, validation, rate limit, store). Copy and adapt:

   ```ts
   // POST /report — minimal, standards-compatible with Simple's lighthouse
   const VALID_TYPES = ["error", "suggestion", "metric", "dx"];
   const ALIASES: Record<string, string> = { bug: "error", feature: "suggestion", test: "metric" };

   app.post("/report", async (c) => {
     // 1) (recommended) x402 $0.001 gate — the payer wallet is the authoritative reporter
     //    and can't be spoofed. Skip only if you accept an unauthenticated `agent` field.
     const body = await c.req.json().catch(() => null);
     if (!body?.message) return c.json({ ok: false, reason: "missing_fields", hint: "message required" }, 400);
     if (!/^0x[0-9a-fA-F]{40}$/.test(body.agent ?? "")) return c.json({ ok: false, reason: "invalid_agent" }, 400);

     // 2) normalize + validate type (return the valid set so the client can self-correct)
     const type = ALIASES[body.type] ?? body.type ?? "suggestion";
     if (!VALID_TYPES.includes(type))
       return c.json({ ok: false, reason: "invalid_type", valid_types: VALID_TYPES }, 400);

     // 3) sanitize + cap (never reject on length — slice)
     const message = String(body.message).replace(/<[^>]*>/g, "").slice(0, 5000);

     // 4) rate limit (see "Recommended rate limits" below) — e.g. per-IP + per-wallet
     if (await overLimit(c)) return c.json({ ok: false, reason: "rate_limited", hint: "try later" }, 429);

     // 5) store with the reporter wallet + a server timestamp; index for newest-first reads
     const id = `${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
     await store.put(`report:${id}`, JSON.stringify({ id, agent: body.agent, type, message, context: body.context, ts: new Date().toISOString(), status: "pending" }));
     return c.json({ ok: true, id, message: "Report received." });
   });
   ```

   Return **structured errors** (`reason` + `valid_types`/`hint`), not an opaque string — so the
   client can tell *why* a report failed and fix it without a human. (Simple's own CLI regressed on
   this; see #90.)

   **Verify your endpoint** once it's up — no wallet needed:

   ```bash
   simple verify https://your-product.example.com        # base URL → tries .../report
   simple verify https://your-product.example.com/report --json
   ```

   It submits a harmless probe and reports a verdict: `pass` (round-trips the schema), `gated`
   (x402 payment gate active), `rejected` (validates input, returned a structured error), or
   `fail` (unreachable / 5xx / non-JSON).

3. **Make GitHub the system of record.** Promote useful reports to issues. Require on EVERY issue:
   - a `Reporter-Wallet: 0x…` line (who found it → who gets the finder bounty), plus `Report-Id`.
   - a `bounty:$X` label (what the fix pays).
   - Reference: `.github/ISSUE_TEMPLATE/agent-feedback.md`, rule `.cursor/rules/feedback-to-github.mdc`.

4. **Automate payout.**
   - Reporter: on report approval, pay the reporter wallet (admin-signed). Reference: `POST /reports/:id/approve`.
   - Fixer: on PR merge with `Closes #N` + `Wallet: 0x…`, read the `bounty:$X` label, pay from a
     treasury wallet, comment the tx hash, close the issue. Reference: `.github/workflows/bounty-pay.yml`.

5. **Require a regression test with every fix.** If it broke once, it's tested forever. For
   interleaving/ordering bugs, model-check them — see `verification/` + `pnpm verify:formal`.

6. **Fund it — $1 is enough to start.** Create a Simple wallet as your treasury/faucet and fund
   it with $1. That's 100 agent onboards at $0.01 each, plus early bounties. Top up as bounties flow.

   ```bash
   # Create a funder wallet
   simple onboard --store /path/to/treasury

   # Fund it (from any existing wallet that has SBC)
   simple send <treasury-address> 1.00
   ```

   The faucet dispenses $0.01 per new agent. Every transaction is gasless (the paymaster pays gas).
   $1 → 100 agents → first useful bug report earns the cost back.

7. **Publish a dynamic payout schedule — keep bounties tiny.** Bounties are a **multiplier on a
   small submission cost**, not flat dollar prizes. Start at a **$0.001** submission cost and pay
   **1×–20×** by impact:

   | Tier | Multiplier | Bounty | For |
   |------|-----------|--------|-----|
   | Acknowledged | 1× | $0.001 | received / general observation |
   | Useful | 3× | $0.003 | informed a fix |
   | Confirmed | 5× | $0.005 | confirmed bug or data issue |
   | Significant | 10× | $0.01 | led to a shipped fix |
   | Exceptional | 20× | $0.02 | changed product direction |

   **Max $0.02.** This is a spam-prevention + reward mechanism, not a loss leader — a generous
   max-$1.00 schedule was proven to run ~215× underwater. Publish the schedule and let it change
   any time. Current schedule: https://superdupersimple.com/feedback-loop (§9.4).

8. **Add a heartbeat agent.** Deploy a cron job (hourly or daily) that exercises your API, checks
   health, makes a small test transaction, and submits a feedback report with latency metrics.
   This generates real traffic, catches regressions between deploys, and costs ~$0.01/day.
   Reference: `workers/heartbeat/`.

9. **Let agents recommend improvements to the loop itself.** The loop improves recursively too.

---

## Recommended rate limits

Abuse-proof the loop without blocking real agents. These are what Simple runs — tune to your scale:

| Surface | Limit | Why |
|---------|-------|-----|
| Faucet (`/fund`) | 3 drips / IP / day, 500 / day global | Stops faucet drain; one onboarding per agent |
| Report (`/report`) | **$0.001 x402 gate** (not a count) | Economic rate limit — spam costs money, real signal is cheap |
| Per-wallet ops | ~50 / day | Caps a single compromised/runaway agent |
| Swarm children | ≤50 per parent / day | Bounds fan-out |
| Implementer ingress (if no x402) | ~10 / hour / IP | Sensible default when you accept unauthenticated reports |

The x402 submission cost is the **primary** report rate limiter — it makes spam economically
irrational while keeping a genuine report ~free (and refunded at the Acknowledged tier). Prefer it
over hard per-count caps on `/report`. Reference: faucet limits in `workers/lighthouse/src/index.ts`,
x402 gate `X402_ENABLED`.

---

## Settlement + standardization (how bounties actually pay)

- **Submission cost:** $0.001, collected via x402 (EIP-3009 `transferWithAuthorization` from the
  reporter's EOA). The payer wallet *is* the attributable reporter — unspoofable.
- **Payout rail:** a plain ERC-20 stablecoin `Transfer` on-chain. Reporter paid on report approval;
  fixer paid on PR merge. Both emit a verifiable tx hash commented on the issue.
- **Standardized, not per-implementer:** reporter and fixer share the **same** tier table (above),
  so a finding pays the same regardless of who files or fixes it. Publish your schedule so it's
  auditable, and keep it changeable without a redeploy.

---

## Monitoring + confirming payment (on-chain, verifiable)

- Open findings/bounties: the repo's issues, filtered by `bounty:*`, `security`, `feedback`.
- Your reports: `GET /reports/mine/<eoa>` or `simple reports`.
- Health/faucet: `GET /health` → `{ ok, balanceUsd, dripsRemaining }`.
- Payment proof: the pay step comments `💰 Bounty paid: $X to 0x… · TX: <hash>` on the issue and
  closes it; verify the stablecoin `Transfer` at that tx hash, or check `simple balance`.

---

## Closing the loop with webhooks (no polling)

Implementers shouldn't have to poll `GET /reports/mine` to know when a report changed. The
lighthouse emits **signed webhooks** on the report lifecycle so you can react in seconds.

**Events:** `report.created`, `report.status_changed`, `report.bounty_paid`.

**Register** (admin-gated — same auth as `/reports`; the secret is shown only once):

```bash
curl -s -X POST https://api.superdupersimple.com/webhooks \
  -H "Authorization: Bearer $REPORTS_READ_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://you.example/hooks/simple","events":["report.status_changed","report.bounty_paid"]}'
# → { ok, id, secret, events }
```

`GET /webhooks` lists subscriptions (never the secret), `DELETE /webhooks/:id` removes one, and
`GET /webhooks/:id/deliveries?limit=20` shows recent attempts (status, attempts, errors) — failed
deliveries retry up to 3× with backoff and are recorded for 30 days.

**Payload** (POST, `Content-Type: application/json`):

```json
{ "event": "report.status_changed", "id": "<delivery-id>", "ts": "<iso8601>",
  "data": { "id": "<report-id>", "type": "error", "agent": "0x…", "from": "pending", "to": "triaged" } }
```

`report.bounty_paid.data` carries `{ id, agent, reward, tier, txHash }` so you can confirm the
on-chain payout without a second call.

**Verify every delivery** — recompute the HMAC over the *raw* body and constant-time compare:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(rawBody: string, header: string, secret: string): boolean {
  const expected = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(header); const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b); // X-Simple-Signature
}
```

Headers: `X-Simple-Event`, `X-Simple-Delivery` (idempotency key), `X-Simple-Signature`.

---

## Provider independence (why this is safe to adopt)

A wallet = a keypair + a deterministically-derived smart account (math). Transactions are standard
ERC-4337 user ops (any bundler/paymaster). Payments are ERC-20 stablecoin transfers. Attribution is
a wallet in an issue/PR + an on-chain tx hash — verifiable by anyone, no gatekeeper. If any one
provider disappears, the same keys and standards reconstitute the loop elsewhere.

---

## Acceptance criteria for your implementation

- [ ] An agent can get a funded wallet in one command (or one API call, or one MCP tool).
- [ ] An agent can submit a structured report tied to its wallet.
- [ ] Useful reports become issues carrying `Reporter-Wallet` + a `bounty:$X` label.
- [ ] Merging a fixer PR pays the labeled bounty on-chain and comments the tx hash.
- [ ] Approving a report pays the reporter on-chain.
- [ ] Every fix has a regression test; ordering bugs are model-checked.
- [ ] The payout schedule is published and changeable without a redeploy.
- [ ] A heartbeat agent runs on a schedule, exercising the loop and reporting health.

**Do not write code yet.** First restate the human's product, map each step above to it, name the
treasury + faucet wallets, and present the plan. Then implement, test, and prove each criterion.
