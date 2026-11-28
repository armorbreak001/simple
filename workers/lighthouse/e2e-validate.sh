#!/usr/bin/env bash
# E2E validation script for Simple Lighthouse
# Tests deployed endpoints — validation/error paths only, no money movement.
# Usage: bash e2e-validate.sh [BASE_URL]

set -euo pipefail

BASE="${1:-https://simple-lighthouse.brale-net.workers.dev}"
PASS=0
FAIL=0

check() {
  local name="$1"
  local expected="$2"
  local actual="$3"
  if [ "$expected" = "$actual" ]; then
    echo "  ✓ $name"
    PASS=$((PASS + 1))
  else
    echo "  ✗ $name (expected=$expected, got=$actual)"
    FAIL=$((FAIL + 1))
  fi
}

check_contains() {
  local name="$1"
  local expected="$2"
  local body="$3"
  if echo "$body" | grep -q "$expected"; then
    echo "  ✓ $name"
    PASS=$((PASS + 1))
  else
    echo "  ✗ $name (expected body to contain '$expected')"
    FAIL=$((FAIL + 1))
  fi
}

echo "=== Simple Lighthouse E2E Validation ==="
echo "Target: $BASE"
echo ""

# -- Health --
echo "[Health]"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/health")
check "GET /health" "200" "$STATUS"

# -- OpenAPI --
echo "[Documentation]"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/openapi.json")
check "GET /openapi.json" "200" "$STATUS"
BODY=$(curl -s "$BASE/openapi.json")
check_contains "openapi.json has paths" '"paths"' "$BODY"

STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/skill")
check "GET /skill" "200" "$STATUS"
BODY=$(curl -s "$BASE/skill")
check_contains "/skill has escrow section" "escrow" "$BODY"
check_contains "/skill has budget/request section" "budget/request" "$BODY"
check_contains "/skill has api/pay section" "api/pay" "$BODY"

# -- Reports auth --
echo "[Security: auth]"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/reports/suggestions")
check "GET /reports/suggestions without auth" "403" "$STATUS"

# -- Escrow nonce --
echo "[Security: escrow nonce]"
BODY=$(curl -s "$BASE/escrow/nonce")
check_contains "GET /escrow/nonce returns nonce" '"nonce"' "$BODY"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/escrow/nonce")
check "GET /escrow/nonce status" "200" "$STATUS"

# -- Escrow without txHash --
echo "[Security: escrow validation]"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/escrow" \
  -H "Content-Type: application/json" \
  -d '{"sponsor":"0x1234567890123456789012345678901234567890","amount":"1000000","signature":"0xmock"}')
check "POST /escrow without nonce" "400" "$STATUS"

STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/escrow" \
  -H "Content-Type: application/json" \
  -d '{"sponsor":"0x1234567890123456789012345678901234567890","amount":"1000000","signature":"0xmock","nonce":"invalid-nonce"}')
check "POST /escrow with invalid nonce" "403" "$STATUS"

# -- Approval null sponsor --
echo "[Security: approval bypass]"
# Create a fake proposal for testing (will likely 404 or 403)
STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/approvals/nonexistent/sign" \
  -H "Content-Type: application/json" \
  -d '{"sponsor":"0x1234567890123456789012345678901234567890","signature":"0xmock"}')
check "POST /approvals/nonexistent/sign" "404" "$STATUS"

# -- API pay without grant --
echo "[Security: api/pay]"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/api/pay" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/api/test","from":"0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef","maxAmount":"0.001"}')
check "POST /api/pay without grant" "403" "$STATUS"

# -- Spending key for unknown --
echo "[Spending keys]"
BODY=$(curl -s "$BASE/spending-key/0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef")
check_contains "GET /spending-key unknown has hasKey:false" '"hasKey":false' "$BODY"

# -- Budget request --
echo "[Budget request flow]"
BODY=$(curl -s -X POST "$BASE/budget/request" \
  -H "Content-Type: application/json" \
  -d '{"agent":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","amount":"10.00","purpose":"E2E test"}')
check_contains "POST /budget/request returns requestId" '"requestId"' "$BODY"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/budget/request" \
  -H "Content-Type: application/json" \
  -d '{"agent":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","amount":"10.00","purpose":"E2E test"}')
check "POST /budget/request status" "200" "$STATUS"

# -- Budget approve nonexistent --
STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/budget/approve/nonexistent")
check "GET /budget/approve/nonexistent" "404" "$STATUS"

# -- Speed: informational timing --
# -- Route collision checks (the escrow/nonce bug class) --
echo "[Route collisions: literal vs parameterized]"
BODY=$(curl -s "$BASE/escrow/nonce")
check_contains "GET /escrow/nonce is not shadowed by /escrow/:sponsor" '"nonce"' "$BODY"
# Verify the nonce response does NOT contain invalid_sponsor
if echo "$BODY" | grep -q "invalid_sponsor"; then
  echo "  ✗ /escrow/nonce is SHADOWED by /escrow/:sponsor — DEPLOY BUG"
  FAIL=$((FAIL + 1))
else
  echo "  ✓ /escrow/nonce not shadowed"
  PASS=$((PASS + 1))
fi

STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/agent/register" \
  -H "Content-Type: application/json" -d '{}')
check "POST /agent/register not shadowed by /agent" "400" "$STATUS"

BODY=$(curl -s -X POST "$BASE/fund/batch/self" \
  -H "Content-Type: application/json" -d '{}')
check_contains "POST /fund/batch/self not shadowed by /fund/batch" '"missing_from"' "$BODY"

# -- Skill + OpenAPI completeness --
echo "[Documentation completeness]"
SKILL=$(curl -s "$BASE/skill")
check_contains "/skill has relay auth section" "X-Simple-Signature" "$SKILL"
check_contains "/skill has register endpoint" "/agent/register" "$SKILL"
check_contains "/skill has budget request section" "budget/request" "$SKILL"

OPENAPI=$(curl -s "$BASE/openapi.json")
check_contains "OpenAPI has /agent/register" '"/agent/register"' "$OPENAPI"
check_contains "OpenAPI has /fund/batch/self" '"/fund/batch/self"' "$OPENAPI"
check_contains "OpenAPI has relay server" 'simple-relay' "$OPENAPI"

echo ""
echo "[Speed: informational]"
TIME_MS=$(curl -s -o /dev/null -w "%{time_total}" "$BASE/health" | awk '{printf "%.0f", $1*1000}')
echo "  ℹ GET /health: ${TIME_MS}ms"

echo ""
echo "=== Results: $PASS passed, $FAIL failed ==="
if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
