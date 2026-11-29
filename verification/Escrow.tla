---- MODULE Escrow ----
\* Models the sponsored-fund escrow debit in workers/lighthouse/src/index.ts (/fund).
\* Promise: a sponsor never funds more drips than its escrow budget holds.
\*
\* Current code (Atomic = FALSE):
\*   escrowBalance = await FUNDED.get(escrowKey)        // Read   (budget B)
\*   budget = BigInt(escrowBalance)
\*   if (budget < dripAmount) return budget_exhausted   // Check
\*   await FUNDED.put(escrowKey, (budget - dripAmount)) // Debit  (writes the value it READ)
\*   ... await sendDrip(...)                            // the drip is authorized/sent
\* Read / Check / Debit are separate awaits and the Debit writes back the stale
\* `budget` it read, so two concurrent sponsored funds both read B, both pass, and
\* the second Debit overwrites the first: one debit recorded, two drips authorized.
\*
\* Fixed (Atomic = TRUE): one indivisible read-check-debit (Durable Object / CAS).

EXTENDS Integers, FiniteSets

CONSTANT Requests       \* concurrent sponsored /fund requests for the SAME sponsor
CONSTANT InitialBudget  \* escrow budget in drip units
CONSTANT Atomic

VARIABLES budget,       \* escrow balance in drip units (what KV holds)
          authorized,   \* drips that passed the check and get sent (pool/sponsor pays each)
          pc,
          seen          \* budget value each request read at its Read step

vars == <<budget, authorized, pc, seen>>

TypeOK ==
  /\ budget \in -Cardinality(Requests)..InitialBudget
  /\ authorized \in 0..Cardinality(Requests)
  /\ pc \in [Requests -> {"read", "check", "debit", "done", "abort"}]
  /\ seen \in [Requests -> -1..InitialBudget]

Init ==
  /\ budget = InitialBudget
  /\ authorized = 0
  /\ pc = [r \in Requests |-> "read"]
  /\ seen = [r \in Requests |-> -1]

\* ── KV path (current code) ──
Read(r) ==
  /\ ~Atomic /\ pc[r] = "read"
  /\ seen' = [seen EXCEPT ![r] = budget]
  /\ pc' = [pc EXCEPT ![r] = "check"]
  /\ UNCHANGED <<budget, authorized>>

Check(r) ==
  /\ ~Atomic /\ pc[r] = "check"
  /\ IF seen[r] >= 1
       THEN pc' = [pc EXCEPT ![r] = "debit"]
       ELSE pc' = [pc EXCEPT ![r] = "abort"]
  /\ UNCHANGED <<budget, authorized, seen>>

Debit(r) ==
  /\ ~Atomic /\ pc[r] = "debit"
  /\ budget' = seen[r] - 1              \* writes back the STALE value it read
  /\ authorized' = authorized + 1       \* this drip is sent
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED seen

\* ── Durable-Object path (fix): indivisible read-check-debit on current budget ──
Claim(r) ==
  /\ Atomic /\ pc[r] = "read"
  /\ IF budget >= 1
       THEN /\ budget' = budget - 1
            /\ authorized' = authorized + 1
            /\ pc' = [pc EXCEPT ![r] = "done"]
       ELSE /\ UNCHANGED <<budget, authorized>>
            /\ pc' = [pc EXCEPT ![r] = "abort"]
  /\ UNCHANGED seen

Terminating ==
  /\ \A r \in Requests : pc[r] \in {"done", "abort"}
  /\ UNCHANGED vars

Next ==
  \/ \E r \in Requests : Read(r) \/ Check(r) \/ Debit(r) \/ Claim(r)
  \/ Terminating

Spec == Init /\ [][Next]_vars

\* The promise: never authorize more drips than the budget held.
WithinBudget == authorized <= InitialBudget
====
