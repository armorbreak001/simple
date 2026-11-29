/**
 * Codebase context for the agent.
 *
 * Provides essential knowledge so Claude doesn't have to guess
 * addresses, file paths, conventions, or architecture.
 *
 * This is the "brain" — updated whenever the codebase changes.
 */

import { Octokit } from "@octokit/rest";

export function getOctokit() {
  return new Octokit({ auth: process.env.GITHUB_TOKEN });
}

export function getRepo() {
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split("/");
  return { owner, repo };
}

/**
 * Key files the agent should always read for context.
 * Ordered by importance — most critical first.
 */
const CONTEXT_FILES = [
  "AGENTS.md",          // Key addresses, architecture, conventions, operations
  "README.md",          // Install, architecture overview, constants
  ".cursor/rules/simple-project.mdc",  // Project conventions and rules
];

/**
 * Essential constants the agent must know.
 * Avoids Claude guessing wrong addresses or values.
 */
export const CONSTANTS = `
## Key Addresses (Radius, chain 723487)
- SBC Token: 0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb (6 decimals)
- EntryPoint: 0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F
- Factory: 0x7d8fB3E53d345601a02C3214e314f28668510b03
- Paymaster: 0xeAe0528eCfa059D96421268dc8FaeC7DcAf5b9F0
- Funder SA (@lighthouse): 0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1
- Admin SA (bpmilne): 0x5429d0AB9927a942184eb9F66A020137045d3064

## Gas & Costs
- All transactions are GASLESS — paymaster sponsors gas
- Paymaster deposit is in RUSD (18 decimals), NOT ETH
- Cost per UserOp: ~0.0002 RUSD
- Users hold SBC (6 decimals), NOT ETH or RUSD

## Architecture
packages/cli/src/cli.ts        — CLI entry point (12 commands)
packages/core/src/             — SDK: vault, balance, sendSbc, deriveSmartAccount
packages/agent/src/index.ts    — Agent SDK re-exports
packages/extension/            — Chrome extension (WXT + React)
workers/lighthouse/src/index.ts — Main backend (6000+ lines): faucet, /send, /report, /health, paylinks, grants
workers/relay/src/index.ts      — ERC-4337 bundler + paymaster proxy, calldata validation
workers/mcp/src/index.ts        — MCP server for AI agents
workers/directory/src/index.ts  — @username registry
workers/auth/src/index.ts       — OAuth consent screen
workers/gas-sponsor/src/index.ts — @simple gas sponsor (auto-converts SBC → RUSD → paymaster)
workers/agent/src/index.ts      — This agent worker
workers/site/src/index.ts       — Landing page

## Conventions
- ALL addresses lowercase before processing
- Never hardcode secrets — use env vars or wrangler secrets
- Denylist blocks sends to SBC contract, EntryPoint, factory, zero address
- Tests: npx vitest run (379+ tests)
- Commits reference issues: fix: description (#N)
- Workers are Cloudflare Workers using Hono
- Each worker has its own wrangler.toml with [vars] and secrets

## Common Mistakes to Avoid
- Using canonical v0.6 EntryPoint address instead of Radius's address above
- Thresholds in ETH instead of RUSD (Radius is gasless, gas price is 0)
- Guessing file paths that don't exist (the monorepo is flat, not nested routes/)
- Adding viem createPublicClient when raw eth_call via fetch works fine
- Suggesting changes to files without reading them first
`;

/**
 * Load context files from the repo.
 * Returns a string with the file contents, truncated to fit in context.
 */
export async function loadContext(octokit, owner, repo) {
  const contents = {};

  for (const path of CONTEXT_FILES) {
    try {
      const { data } = await octokit.repos.getContent({ owner, repo, path });
      if (data.content) {
        contents[path] = Buffer.from(data.content, "base64").toString().slice(0, 6000);
      }
    } catch {
      // File not found — skip
    }
  }

  return Object.entries(contents)
    .map(([path, content]) => `\n━━━ ${path} ━━━\n${content}`)
    .join("\n");
}

/**
 * Load the file tree (top-level structure) for path awareness.
 */
export async function loadFileTree(octokit, owner, repo) {
  try {
    const { data } = await octokit.git.getTree({ owner, repo, tree_sha: "HEAD", recursive: "1" });
    // Filter to source files only, skip node_modules/dist/etc
    const relevantFiles = data.tree
      .filter(f => f.type === "blob")
      .filter(f => !f.path.includes("node_modules"))
      .filter(f => !f.path.includes(".output"))
      .filter(f => !f.path.includes("dist/"))
      .filter(f => !f.path.includes("package-lock"))
      .filter(f => f.path.match(/\.(ts|tsx|mjs|json|toml|md)$/))
      .map(f => f.path);
    return relevantFiles.join("\n");
  } catch {
    return "(file tree unavailable)";
  }
}

/**
 * Build the full system prompt context for Claude.
 */
export async function buildSystemContext(octokit, owner, repo) {
  const [contextDocs, fileTree] = await Promise.all([
    loadContext(octokit, owner, repo),
    loadFileTree(octokit, owner, repo),
  ]);

  return `${CONSTANTS}

## Documentation
${contextDocs}

## File Tree (actual paths — do NOT guess paths not in this list)
${fileTree}`;
}
