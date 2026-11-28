#!/usr/bin/env bash
# Deploy the lighthouse worker and run smoke tests.
# Usage: bash workers/lighthouse/deploy.sh
#
# This script:
# 1. Runs unit tests (must pass before deploying)
# 2. Deploys via wrangler
# 3. Runs E2E smoke tests against the live endpoint
# 4. Fails loudly if any check fails

set -euo pipefail
cd "$(dirname "$0")"

echo "=== Lighthouse Deploy ==="
echo ""

# Step 1: Unit tests
echo "[1/3] Running unit tests..."
npx vitest run 2>&1 | tail -3
echo ""

# Step 2: Deploy
echo "[2/3] Deploying to Cloudflare..."
npx wrangler deploy 2>&1 | grep -E "(Uploaded|Deployed|Version)"
echo ""

# Step 3: Smoke test (wait a moment for edge propagation)
echo "[3/3] Running E2E smoke tests..."
sleep 2
bash e2e-validate.sh

echo ""
echo "✅ Deploy + verify complete"
