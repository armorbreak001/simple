#!/usr/bin/env bash
# Deploy the lighthouse worker and run full verification.
# Usage: bash workers/lighthouse/deploy.sh
#
# Pipeline:
# 1. Unit tests (must pass before deploying)
# 2. Deploy via wrangler
# 3. E2E smoke tests (validation/error paths, no money)
# 4. Canary test (real transaction with canary wallet)

set -euo pipefail
cd "$(dirname "$0")"

echo "=== Lighthouse Deploy ==="
echo ""

# Step 1: Unit tests
echo "[1/4] Running unit tests..."
npx vitest run 2>&1 | tail -3
echo ""

# Step 2: Deploy
echo "[2/4] Deploying to Cloudflare..."
npx wrangler deploy 2>&1 | grep -E "(Uploaded|Deployed|Version)"
echo ""

# Step 3: Smoke test (wait for edge propagation)
echo "[3/4] Running E2E smoke tests..."
sleep 2
bash e2e-validate.sh
echo ""

# Step 4: Canary (real transaction)
echo "[4/4] Running post-deploy canary..."
cd ../..
bash workers/lighthouse/canary.sh
echo ""

echo "✅ Deploy + verify + canary complete"
