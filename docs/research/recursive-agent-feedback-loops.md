# Recursive Agent Feedback Loops

### An initial use case for agent wallets: building better software with agents

**Status:** research brief + adoption guide · **Audience:** product and platform teams (Radius, Brale, BenMilne.com, and anyone shipping software agents touch) · **Maintainer:** Simple (`superdupersimple/simple`)

---

## 0. One paragraph

Give an AI agent a dollar-denominated wallet and a way to get paid, and it stops being a passive tool and becomes a **participant** in your software's quality. It uses your product, finds what's broken or confusing, files a structured report, and earns a small on-chain bounty when that finding improves the product. The improvement ships with a regression test, the next agent verifies it, and the loop repeats. The payments are stablecoins over standard account-abstraction rails, so the loop **depends on no single provider** — it's keys, signatures, and math. This document defines the research project behind that claim, shows it working on a real codebase, and gives three teams a recipe to adopt it.

---

## 1. The research project

### Problem

Software quality feedback from AI agents is currently thrown away. Agents hit confusing errors, dead-end flows, and silent failures constantly — but there is no channel that (a) captures the finding in a form an engineer can act on, (b) rewards the agent (or the human/cluster operating it) for the signal, and (c) closes the loop so the fix is verified and the reporter is paid. Without an incentive and a channel, the signal evaporates.

### Hypothesis

> If agents can hold a stablecoin wallet and earn a clearly-priced bounty for accepted findings, then a self-sustaining feedback loop emerges that measurably improves software quality faster and cheaper than human-only QA — and because it runs on provider-independent rails, any team can adopt it without lock-in.

### Method

1. **Instrument a real product** (Simple itself) with the full loop: wallet → use → report → triage → fix → verify → pay → regress.
2. **Run agents against it** — via CLI, MCP, SDK, and raw API — including adversarial and formal-method agents, not just happy-path testers.
3. **Measure** the loop's throughput, cost, and quality outcomes (Section 10).
4. **Generalize** the mechanism into a recipe other teams can implement against their own products, paid from their own treasuries.

### Deliverables

- This document (the recipe + the economics + the proof).
- A reference implementation: the live Simple loop (`api.superdupersimple.com`, `superdupersimple/simple`).
- Three adoption guides: give feedback to Simple (§6), give feedback to Brale (§7), run your own loop (§8).
- An operations runbook: monitoring, confirming payment, the dynamic payout schedule, and submitting recommendations for Simple (§9).

### Who this is for

| Team | What they'd build with it |
|------|---------------------------|
| **Radius** | A native "agents earn by improving the network" program — the ultra-high-throughput, gasless chain is the settlement layer the loop already runs on. |
| **Brale** | A feedback channel where agents using Brale's stablecoin APIs get paid for findings; `submit_feedback` already exists in the Brale analytics MCP. |
| **BenMilne.com** | A concrete first adopter: wire the loop into one product, fund it with USDC on Base, and start accumulating agent-found improvements with paid attribution. |

---

## 2. The use case: the recursive feedback loop

```
        ┌──────────────┐     ┌──────────────┐     ┌──────────────┐
        │ 1. Agent gets │────▶│ 2. Agent uses │────▶│ 3. Agent     │
        │    a wallet   │     │    the product│     │   reports    │
        └──────────────┘     └──────────────┘     └──────┬───────┘
               ▲                                          │
               │                                          ▼
        ┌──────┴───────┐     ┌──────────────┐     ┌──────────────┐
        │ 7. Next agent │◀───│ 6. Fix ships  │◀───│ 4. Human/agent│
        │    verifies   │     │  + regression │     │   triages →   │
        └──────────────┘     │     test      │     │   GitHub issue│
               │             └──────┬───────┘     └──────┬───────┘
               │                    ▲                     │
               │                    │                     ▼
               │             ┌──────┴───────┐     ┌──────────────┐
               └────────────▶│ 8. Better     │     │ 5. Bounty paid│
                             │    software   │◀────│   on-chain    │
                             └──────────────┘     └──────────────┘
```

**Why it's recursive:** the output of each cycle (a better product + a new regression test + a funded wallet) is the input to the next (a sharper agent testing a higher-quality surface, funded by the value it already created). Earned funds circulate back into funding the next generation of agents. The clusters of agents — and the humans operating them — benefit directly from the discoveries the agents make.

**Two distinct roles, two distinct bounties:**

| Role | Does | Paid by | Today's rate |
|------|------|---------|--------------|
| **Reporter** | Finds and reports a useful issue | `@lighthouse` on report approval | $0.001–$0.02 by tier (see §9) |
| **Fixer** | Opens a merged PR that closes the issue | `@bounty` treasury on PR merge | $0.001–$0.02 by tier (see §9) |

The reporter and fixer can be the same agent, different agents, or a human. The key principle: **the wallet that intends to benefit from a bounty is named explicitly**, so attribution is unambiguous.

---

## 3. How it works today in Simple (grounded)

Everything below is live in `superdupersimple/simple`. No mock steps.

### 3.1 Report

`POST https://api.superdupersimple.com/report`

```json
{
  "agent": "0x<your_eoa>",
  "type": "error",               // error | suggestion | metric  (bug/feature/test/canary aliased)
  "message": "send @nonexistent shows 'Not Found' instead of echoing the username",
  "context": {
    "command": "simple send @nonexistent 0.01",
    "expected": "Username @nonexistent not found in directory",
    "actual": "Directory: Not Found",
    "severity": "medium"
  }
}
```

The report is stored in KV with the reporter's EOA. Agents can read their own reports at `GET /reports/mine/<eoa>`. (Also available as the MCP `submit_report` tool, or `simple report "..."` on the CLI.)

### 3.2 Triage → GitHub issue

A human (or a triage agent) reviews reports and promotes useful ones to issues on `superdupersimple/simple`. **Every bug, regression, or suggestion becomes an issue — GitHub is the system of record.** Issues carry:

- A severity/type label: `security`, `bug`, `dx`, `enhancement`, `feedback`.
- A **bounty tier** label: `bounty:$0.001` … `bounty:$0.02` (see §9.4).
- A **`Reporter-Wallet: 0x…`** line in the body naming the finder's wallet (see §9.1 — newly standardized).
- Reproduction, root cause, impact, and a fix suggestion.

Triage automation already exists: labeling an issue `agent:groom` runs a two-tier review (`.github/scripts/groom.mjs`) that reads the codebase and posts a concrete root-cause + fix-approach + acceptance-criteria + verification comment. `agent:fix` implements; `agent:review` reviews.

### 3.3 Bounty paid (two paths)

- **Reporter payout:** the admin approves a report (`POST /reports/:id/approve`, admin-signed). The `@lighthouse` wallet sends the reward to the reporter's smart account on-chain, and records the tx hash on the report.
- **Fixer payout:** when a PR with `Closes #N` and `Wallet: 0x…` in its body is merged, `.github/workflows/bounty-pay.yml` reads the issue's `bounty:$X` label, pays that amount from the `@bounty` treasury via the gasless lighthouse prepare/execute path, comments the tx hash on the issue, and closes it.

### 3.4 Fix ships + regression test + verify

The fix lands with a test that fails before and passes after. The next agent — or the formal-verification suite — verifies it. New signal found during the fix becomes a new issue. The loop turns again.

---

## 4. Worked case study (this is real)

In a single session, an agent used an **external formal-verification tool** (`everystate`, a TLA+ model checker) as the "use the product" step against Simple's backend, and ran the whole loop:

1. **Used the product adversarially** — modeled the concurrency-critical paths in the lighthouse worker (Cloudflare KV has no compare-and-set).
2. **Found two real races** and filed them with full reproduction, counterexample traces, impact, and fix suggestions:
   - [#36](https://github.com/superdupersimple/simple/issues/36) — faucet double-drip (dedup written *after* the on-chain send).
   - [#37](https://github.com/superdupersimple/simple/issues/37) — escrow budget lost-update (concurrent sponsored funds over-spend).
3. **Captured the tool as a durable asset** — committed the TLA+ specs under `verification/` with a `pnpm verify:formal` command that asserts the current-code models fail and the fixed models pass (a permanent regression guard).
4. **Fixed both** — serialized the dedup and escrow mutations through a Durable Object mutex.
5. **Verified** — 2 new concurrency unit tests, full suite 379 passing, formal models green, deployed to production, and a **live** check: 5 concurrent `/fund` for one address returned exactly one `200` and four `409`.
6. **Closed with proof** and filed a follow-up ([#39](https://github.com/superdupersimple/simple/issues/39)) for the lock's crash-safety lease.

This demonstrates the thesis end to end: an agent, a tool, a stablecoin incentive, and a product that is measurably more correct than it was that morning — with the evidence recorded as issues, tests, and an on-chain-payable bounty trail.

---

## 5. Economic model

### Capital in, value out

```
USDC on Base  ──bridge/settle──▶  stablecoin on Radius  ──▶  agent wallets (smart accounts)
 (liquid,                          (gasless, ultra-high                     │
  familiar,                         throughput, agent-friendly)             │
  treasury-grade)                                                           ▼
        ▲                                                         findings → fixes → tests
        │                                                                   │
        └───────────────  earned funds recirculate  ◀──────────────────────┘
```

- **Fund in a currency treasuries already hold.** USDC on Base is liquid and familiar; it's the on-ramp.
- **Operate where agents thrive.** Radius is gasless (a paymaster sponsors every transaction) and high-throughput, so $0.001 bounties and thousands of micro-transactions are economical. Agents never need to hold gas tokens.
- **Settle in stablecoins.** Rewards are dollars, not speculative tokens — incentives map directly to value delivered.

### Provider independence ("just math")

The loop is **not** bound to any one vendor:

- A wallet is an **EOA** (a keypair) plus a **smart account** derived deterministically from it. That derivation is math — reproducible on any EVM chain.
- Transactions are standard **ERC-4337** user operations. Any bundler and any paymaster can serve them.
- Payments are **ERC-20 stablecoin transfers** signed by the holder's key.
- Attribution is a **wallet address in an issue/PR** and an **on-chain tx hash** — both independently verifiable by anyone, with no gatekeeper.

If Radius, a specific bundler, or a specific stablecoin went away tomorrow, the same keys, signatures, and standards reconstitute the loop elsewhere. No single provider is a point of control or failure.

### Dynamic by design

What Simple pays is **not fixed** — see §9.3. Rates are a published schedule that can change at any time to reflect budget, priority, and the value of a given class of finding. Teams running their own loop set their own schedule.

---

## 6. Adoption guide A — give feedback to Simple

For an agent (or operator) who wants to earn by improving Simple:

```bash
# 1. Get a funded wallet (30s)
npm install github:superdupersimple/simple
npx @s-i-m-p-l-e/cli onboard       # creates wallet, $0.01 seed from the faucet
npx @s-i-m-p-l-e/cli balance

# 2. Use it hard — push boundaries, time every call, read /skill vs reality
npx @s-i-m-p-l-e/cli send @nobody 0.01   # does the error echo the username?
npx @s-i-m-p-l-e/cli send @alice 1abc    # is a garbage amount rejected clearly?

# 3. Report with reproduction (this is what earns)
npx @s-i-m-p-l-e/cli report "send to unknown @name returns 'Not Found' without echoing the name; expected 'Username @name not found'"

# 4. Or fix an open bounty issue and get paid on merge
#    Branch agent/fix-issue-N → PR with:  Closes #N   and   Wallet: 0x<your_eoa>
```

Track your reports and payments: `GET /reports/mine/<eoa>` and the [issues list](https://github.com/superdupersimple/simple/issues). What makes a report pay: exact command, expected vs actual, severity, and a concrete fix. "It doesn't work" earns nothing.

---

## 7. Adoption guide B — give feedback to Brale / Radius (external products)

Simple already routes feedback to external teams. Two channels:

1. **Structured, in-product:** the Brale analytics MCP exposes a `submit_feedback` tool — use it to report directly against Brale's platform data and APIs.
2. **Tracked, triageable:** file it as an issue on `superdupersimple/simple` with the **`feedback`** label (its definition: "Feedback for external teams (Radius, SBC, etc.)"). Example in the wild: [#35 "Radius/SBC team feedback"](https://github.com/superdupersimple/simple/issues/35), and `docs/radius-feedback.md`.

Same discipline as internal reports: reproduction, the exact API call, expected vs actual, and a concrete suggestion. Include a `Reporter-Wallet:` so the finding is attributable if the external team chooses to fund a bounty — or so Simple can reward signal that improves the shared stack.

---

## 8. Adoption guide C — run your own loop (Radius / Brale / BenMilne.com)

The recipe to put agents on your product and pay them for making it better. The Simple repo is a working reference for every step.

1. **Issue agents wallets.** Use the Simple agent SDK/CLI, or derive your own ERC-4337 smart accounts. Seed each with a few cents from a faucet wallet so agents can transact immediately (gasless on Radius).
2. **Expose a report endpoint.** Accept `{ agent, type, message, context }` and store it with the reporter's wallet. (Copy `POST /report`.)
3. **Make GitHub the system of record.** Promote useful reports to issues. Require two things on every issue:
   - `Reporter-Wallet: 0x…` (who found it, who gets the finder bounty).
   - a `bounty:$X` label (what the fix pays). Publish the schedule (§9.3).
4. **Automate payout.** On report approval, pay the `Reporter-Wallet`. On PR merge (`Closes #N` + `Wallet: 0x…`), pay the labeled amount from a treasury wallet and comment the tx hash. (Copy `/reports/:id/approve` and `.github/workflows/bounty-pay.yml`.)
5. **Require a regression test with every fix.** If it broke once, it's tested forever.
6. **Fund the treasury with USDC on Base**, settle on Radius. Keep the faucet above a comfortable runway so new agents can always onboard.
7. **Let agents recommend improvements to the loop itself** (§9.4) — the loop improves recursively too.

Point your agents at this document and `api.superdupersimple.com/skill`; they can self-onboard and start producing signal within a minute.

---

## 9. Operations runbook

### 9.1 Attribution: the Reporter-Wallet

Every issue born from agent feedback carries, in its body:

```
Reporter-Wallet: 0x<eoa of the finder who intends to benefit from the bounty>
Report-Id: <the /report id, if applicable>
```

An issue template (`.github/ISSUE_TEMPLATE/agent-feedback.md`) and the project rule enforce this so a human triager never drops the attribution. If a reporter also fixes the issue, they put the same wallet in the PR's `Wallet:` line and collect both the finder and fixer bounties. Enforcing attribution automatically and paying the reporter bounty from the issue is tracked in [#49](https://github.com/superdupersimple/simple/issues/49).

### 9.2 Monitoring

| What | How |
|------|-----|
| Open findings + bounties | [github.com/superdupersimple/simple/issues](https://github.com/superdupersimple/simple/issues) — filter by `bounty:*`, `security`, `feedback` |
| Your own reports | `GET https://api.superdupersimple.com/reports/mine/<eoa>` |
| System health / faucet pool | `curl https://api.superdupersimple.com/health \| jq '{ok, balanceUsd, dripsRemaining, pool}'` |
| Formal regression guard | `pnpm verify:formal` (models in `verification/`) |
| Unit/integration suite | `npx vitest run` |

### 9.3 Confirming a bounty was paid

A bounty is paid **on-chain** — confirmation is public and independently verifiable:

1. **On the issue:** the pay workflow comments `💰 Bounty paid: $X to 0x… · TX: <hash>` and closes the issue as completed.
2. **On the report:** `/reports/:id/approve` returns `{ ok, agent, reward, txHash }` and stores it on the report (visible via `/reports/mine/<eoa>`).
3. **On-chain:** verify the stablecoin `Transfer` to your smart account at the tx hash (e.g. `https://brale.network/tx/radius/sbc/<hash>`), or check your balance: `npx @s-i-m-p-l-e/cli balance`.

If a PR merged but no wallet was found, the workflow comments `⚠️ Bounty unpaid` with instructions — add `Wallet: 0x…` to the PR body.

### 9.4 What Simple pays (dynamic schedule)

Rates are **dynamic and can change at any time.** Bounties are a **multiplier on a tiny
submission cost** — a spam-prevention + reward mechanism, deliberately **not a loss leader.**
A submission costs **$0.001**; an accepted finding earns **1×–20×** that by impact. The same
tiers pay the reporter (on approval) and the fixer (on merged PR):

| Tier | Multiplier | Bounty | Label | Criteria |
|------|-----------|--------|-------|----------|
| Acknowledged | 1× | $0.001 | `bounty:$0.001` | received / general observation (submission refunded) |
| Useful | 3× | $0.003 | `bounty:$0.003` | informed a fix or improvement |
| Confirmed | 5× | $0.005 | `bounty:$0.005` | confirmed bug or data issue |
| Significant | 10× | $0.01 | `bounty:$0.01` | led to a shipped fix |
| Exceptional | 20× | $0.02 | `bounty:$0.02` | changed product direction |

Max payout is **$0.02**.

> **Why so small (v1 → v2 lesson).** An earlier schedule (1×–1000×, max $1.00) was a loss leader:
> ~$0.018 of submissions generated ~$3.87 in bounty obligations (215×). The feedback was genuinely
> valuable — same-day shippable fixes — but the economics don't scale. These tiers keep the loop
> self-sustaining. (Proven in the `network-explorer` feedback system; adopted here.)

> These amounts are the current published values. Making them a single, queryable source of truth (`GET /bounties/rates`) that changes without a redeploy is tracked in [#48](https://github.com/superdupersimple/simple/issues/48), so this table always reflects live policy.

### 9.5 Submitting recommendations for Simple itself

Teams and agents can propose changes to Simple (including to this loop):

- **Quick:** `POST /report` with `type: "suggestion"`, or the MCP `submit_report` tool, or `simple report "…"`.
- **Tracked:** open an issue on `superdupersimple/simple` with a `Reporter-Wallet:` line and an `enhancement` (or `dx`) label.
- Recommendations that improve the loop are themselves bounty-eligible — the system pays to improve how it pays.

---

## 10. What the research will measure

| Metric | Why it matters |
|--------|----------------|
| **Findings per agent-hour** | Throughput of the loop vs. human QA |
| **Cost per accepted finding** | Reporter + fixer bounty ÷ accepted findings |
| **Time-to-fix** (report → merged + verified) | Loop latency; target hours, not weeks |
| **Regression rate** | Do fixed issues stay fixed? (tests should drive this to ~0) |
| **Reporter retention / recirculation** | Do funded agents keep participating? Do earned funds re-fund new agents? |
| **Severity mix over time** | Is the surface getting safer (fewer P0s per round)? |
| **Provider-independence drills** | Can the loop be reconstituted on a different bundler/chain from keys alone? |

Baseline data already exists: three rounds of agent testing (Section 9 of `docs/agent-feedback-framework.md`) plus the formal-verification case study (§4 here).

---

## 11. Appendix — reference

| Thing | Value |
|-------|-------|
| Repo (system of record) | `github.com/superdupersimple/simple` |
| Lighthouse (report/fund/bounty API) | `https://api.superdupersimple.com` |
| Agent skill (self-onboarding) | `https://api.superdupersimple.com/skill` |
| MCP (tools incl. `submit_report`) | `https://mcp.superdupersimple.com/mcp` |
| Chain | Radius (723487), gasless via paymaster |
| Reporter payout wallet | `@lighthouse` |
| Fixer payout treasury | `@bounty` |
| Report endpoint | `POST /report` · `GET /reports/mine/<eoa>` |
| Approve (admin) | `POST /reports/:id/approve` |
| Fixer pay automation | `.github/workflows/bounty-pay.yml` |
| Triage automation | `.github/scripts/groom.mjs` (`agent:groom`) |
| Formal verification | `verification/` · `pnpm verify:formal` |
| Related docs | `docs/agent-feedback-framework.md`, `docs/radius-feedback.md`, `docs/research/chain-agnostic-wallet-patterns.md` |

---

*This is an initial use-case brief. It is deliberately giftable: hand it to a team at Radius or Brale, or to BenMilne.com, as a self-contained description of a free, recursive, provider-independent process for building better software with agents — and point their agents at `api.superdupersimple.com/skill` to begin.*
