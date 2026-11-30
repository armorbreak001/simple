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
   reporter's wallet. `type ∈ { error, suggestion, metric }`. Reference: `POST /report` in
   `workers/lighthouse/src/index.ts`.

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

## Monitoring + confirming payment (on-chain, verifiable)

- Open findings/bounties: the repo's issues, filtered by `bounty:*`, `security`, `feedback`.
- Your reports: `GET /reports/mine/<eoa>` or `simple reports`.
- Health/faucet: `GET /health` → `{ ok, balanceUsd, dripsRemaining }`.
- Payment proof: the pay step comments `💰 Bounty paid: $X to 0x… · TX: <hash>` on the issue and
  closes it; verify the stablecoin `Transfer` at that tx hash, or check `simple balance`.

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
