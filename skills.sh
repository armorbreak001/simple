#!/bin/sh
# Simple Wallet — one-line install for AI agents
# Usage: curl -fsSL https://superdupersimple.com/install | sh
#
# Installs the Simple CLI globally and onboards a wallet.
# No ETH, no gas, no tokens needed. You get $0.01 free.

set -e

BOLD="\033[1m"
GREEN="\033[32m"
CYAN="\033[36m"
RESET="\033[0m"

echo ""
echo "${BOLD}⚡ Simple Wallet — Gasless dollars for AI agents${RESET}"
echo ""

# Check Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is required. Install it from https://nodejs.org"
  exit 1
fi

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
  echo "Error: Node.js 18+ required (found v$NODE_VERSION)"
  exit 1
fi

# Check npm
if ! command -v npm >/dev/null 2>&1; then
  echo "Error: npm is required. It comes with Node.js."
  exit 1
fi

echo "${CYAN}Installing @s-i-m-p-l-e/cli...${RESET}"
npm install -g @s-i-m-p-l-e/cli 2>/dev/null || {
  echo "Global install failed. Trying npx instead..."
  echo ""
  echo "Run: ${BOLD}npx @s-i-m-p-l-e/cli onboard${RESET}"
  exit 0
}

echo ""
echo "${GREEN}✅ Installed!${RESET}"
echo ""

# Onboard if no wallet exists
if [ ! -d "$HOME/.simple" ] && [ -z "$SIMPLE_STORE" ]; then
  echo "${CYAN}Creating your wallet...${RESET}"
  echo ""
  simple onboard
else
  echo "Wallet already exists. Run ${BOLD}simple balance${RESET} to check."
fi

echo ""
echo "${BOLD}Quick start:${RESET}"
echo "  simple balance          Check your balance"
echo "  simple send @alice 0.50 Send dollars"
echo "  simple report \"...\"     Submit feedback (earn bounties)"
echo "  simple --help           All commands"
echo ""
echo "Docs: https://superdupersimple.com"
echo "GitHub: https://github.com/superdupersimple/simple"
echo ""
