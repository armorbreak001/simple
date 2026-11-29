---- MODULE Faucet ----
\* Models the /fund faucet dedup in workers/lighthouse/src/index.ts.
\* Promise: each EOA is funded at most once ("already_funded" otherwise).
\*
\* Current code (Atomic = FALSE):
\*   existing = await FUNDED.get(dedupKey)   // Read  (two awaits later...)
\*   if (existing) return already_funded      // Decide
\*   txHash  = await sendDrip(...)            // Send  (on-chain drip)
\*   await FUNDED.put(dedupKey, timestamp)    // Mark  (write dedup key AFTER send)
\* Read / Decide / Send / Mark are four separate awaits, so other requests
\* for the same EOA interleave between them. KV has no compare-and-set.
\*
\* Fixed (Atomic = TRUE): a single indivisible check-and-set before sending,
\* as a Durable Object (like the paylink-claim DO already in the code) provides.

EXTENDS Naturals, FiniteSets

CONSTANT Requests   \* concurrent /fund requests for the SAME eoa
CONSTANT Atomic     \* TRUE models a Durable-Object/CAS dedup; FALSE models KV read-then-write

VARIABLES kv,       \* dedup key: "none" or "set"
          drips,    \* count of on-chain drips actually sent (the pool is debited each one)
          pc,       \* per-request step
          seen      \* value each request read at its Read step

vars == <<kv, drips, pc, seen>>

TypeOK ==
  /\ kv \in {"none", "set"}
  /\ drips \in 0..Cardinality(Requests)
  /\ pc \in [Requests -> {"read", "decide", "send", "mark", "done", "abort"}]
  /\ seen \in [Requests -> {"unknown", "none", "set"}]

Init ==
  /\ kv = "none"
  /\ drips = 0
  /\ pc = [r \in Requests |-> "read"]
  /\ seen = [r \in Requests |-> "unknown"]

\* ── KV path (current code): read, decide, send, then mark — four atomic steps ──
Read(r) ==
  /\ ~Atomic /\ pc[r] = "read"
  /\ seen' = [seen EXCEPT ![r] = kv]
  /\ pc' = [pc EXCEPT ![r] = "decide"]
  /\ UNCHANGED <<kv, drips>>

Decide(r) ==
  /\ ~Atomic /\ pc[r] = "decide"
  /\ IF seen[r] = "set"
       THEN pc' = [pc EXCEPT ![r] = "abort"]
       ELSE pc' = [pc EXCEPT ![r] = "send"]
  /\ UNCHANGED <<kv, drips, seen>>

Mark(r) ==
  /\ ~Atomic /\ pc[r] = "mark"
  /\ kv' = "set"
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<drips, seen>>

\* ── Durable-Object path (fix): one indivisible check-and-set, then send ──
Claim(r) ==
  /\ Atomic /\ pc[r] = "read"
  /\ IF kv = "none"
       THEN /\ kv' = "set"
            /\ pc' = [pc EXCEPT ![r] = "send"]
       ELSE /\ kv' = kv
            /\ pc' = [pc EXCEPT ![r] = "abort"]
  /\ UNCHANGED <<drips, seen>>

\* ── Shared: the on-chain drip (debits the pool) ──
Send(r) ==
  /\ pc[r] = "send"
  /\ drips' = drips + 1
  /\ pc' = [pc EXCEPT ![r] = IF Atomic THEN "done" ELSE "mark"]
  /\ UNCHANGED <<kv, seen>>

Terminating ==
  /\ \A r \in Requests : pc[r] \in {"done", "abort"}
  /\ UNCHANGED vars

Next ==
  \/ \E r \in Requests : Read(r) \/ Decide(r) \/ Mark(r) \/ Claim(r) \/ Send(r)
  \/ Terminating

Spec == Init /\ [][Next]_vars

\* The promise: the EOA is dripped at most once.
FundedAtMostOnce == drips <= 1
====
