# Formal verification

Model checks for concurrency-critical parts of the Simple backend, using
[everystate](https://github.com/mattzcarey/everystate) (a TLA+ model checker — no Java needed).

A test checks the cases someone thought to write. A model checker checks **every** interleaving
of a small model of the design. We use it for the check-then-act races in `workers/lighthouse`
(Cloudflare KV has no compare-and-set or transactions).

## Run

```sh
pnpm verify:formal          # runs every model and asserts the expected verdict
# or directly:
./verification/check.sh
# or one spec:
npx everystate verification/Faucet.tla
```

`check.sh` asserts that each model of the **current** code fails (the race is found) and each
model of the **fix** passes — so it doubles as a regression guard: if someone reintroduces a
non-atomic read-modify-write, the corresponding `*Fixed` invariant breaks here.

## Specs

| Spec | Promise | Models |
|---|---|---|
| `Faucet.tla` | Each EOA is funded at most once | `/fund` dedup — `Atomic=FALSE` (KV read-then-write, **fails**) vs `Atomic=TRUE` (DO claim-lock, **passes**) — issue #36 |
| `Escrow.tla` | A sponsor never funds more drips than its budget | `/fund` escrow debit — `Atomic=FALSE` (KV read-check-write, **fails**) vs `Atomic=TRUE` (per-sponsor mutex, **passes**) — issue #37 |

Each `.tla` carries, in comments, the exact `index.ts` lines and functions it stands for. Each
action is one indivisible step in the code (a read followed by a write is two actions unless a
lock makes it one).

## Exit codes (everystate / TLC)

| Exit | Meaning |
|---|---|
| 0 | every reachable state checked, no violation |
| 12 | an invariant is violated (trace printed) |
| 11 | deadlock | 
| 13 | a liveness property is violated |
| 150/151 | the spec / the `.cfg` does not parse |

## What a pass does and does not mean

A pass covers the **model** at the bounds in the `.cfg` (2–3 concurrent requests), not the whole
system. To check the running code against a model, record a run and use
`everystate conform -trace run.jsonl Spec.tla` (see the everystate `formal-verification` skill).
