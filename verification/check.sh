#!/usr/bin/env bash
# Formal verification suite for the Simple backend.
# Runs each TLA+ model through everystate and asserts the expected verdict:
#   *.cfg          — model of the CURRENT code: must FAIL (race found, exit 12)
#   *Fixed.cfg     — model of the atomic fix:   must PASS (exit 0)
#
# Usage: ./verification/check.sh   (or: pnpm verify:formal)
# Requires: npx everystate (npm i -g everystate, or npx downloads it).
set -u
cd "$(dirname "$0")"

fail=0

# expect_exit <expected> <label> <everystate args...>
expect_exit() {
  local expected="$1"; shift
  local label="$1"; shift
  npx --yes everystate "$@" >/dev/null 2>&1
  local got=$?
  if [ "$got" -eq "$expected" ]; then
    echo "  ok   $label (exit $got)"
  else
    echo "  FAIL $label (expected $expected, got $got)"
    fail=1
  fi
}

echo "== #36 Faucet double-drip =="
expect_exit 12 "current code: double-drip race is found"      Faucet.tla
expect_exit 0  "atomic fix: no double-drip"                   -config FaucetFixed.cfg Faucet.tla

echo "== #37 Escrow budget lost-update =="
expect_exit 12 "current code: over-spend race is found"       Escrow.tla
expect_exit 0  "atomic fix: never over budget"                -config EscrowFixed.cfg Escrow.tla

if [ "$fail" -eq 0 ]; then
  echo "All formal checks behaved as expected."
else
  echo "Some formal checks did not match their expected verdict." >&2
fi
exit "$fail"
