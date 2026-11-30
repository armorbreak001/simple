#!/usr/bin/env node
// @s-i-m-p-l-e/mcp — stdio bridge to the hosted Simple MCP server.
//
// Simple's MCP server is a remote, OAuth-protected streamable-HTTP endpoint at
// https://mcp.superdupersimple.com/mcp. MCP clients that prefer a local stdio
// command (Cursor, Claude Desktop, etc.) can run `npx @s-i-m-p-l-e/mcp`, which
// transparently proxies stdio <-> the hosted server using `mcp-remote` and
// handles the browser OAuth sign-in on first use.
//
// Usage:
//   npx @s-i-m-p-l-e/mcp                 # connect to production
//   npx @s-i-m-p-l-e/mcp <url>           # connect to a custom MCP URL
//
// Equivalent remote config (no install) for clients that support remotes:
//   { "mcpServers": { "simple": { "url": "https://mcp.superdupersimple.com/mcp" } } }

import { spawn } from "node:child_process";
import { dirname, resolve as resolvePath } from "node:path";
import { createRequire } from "node:module";

const DEFAULT_URL = "https://mcp.superdupersimple.com/mcp";

// Pass through any user-provided args; default to the production URL.
const args = process.argv.slice(2);
const url = args.find((a) => /^https?:\/\//.test(a)) ?? DEFAULT_URL;
const passthrough = args.filter((a) => a !== url);

const require = createRequire(import.meta.url);

let mcpRemoteBin;
try {
  // Resolve the mcp-remote CLI entrypoint from its own package.json `bin`
  // (version-robust across mcp-remote releases).
  const pkgPath = require.resolve("mcp-remote/package.json");
  const pkg = require("mcp-remote/package.json");
  const binRel =
    typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.["mcp-remote"] ?? "dist/proxy.js";
  mcpRemoteBin = resolvePath(dirname(pkgPath), binRel);
} catch {
  console.error(
    "[simple-mcp] Could not locate 'mcp-remote'. Reinstall with `npm i -g @s-i-m-p-l-e/mcp` " +
      "or point your MCP client straight at the hosted server: " + DEFAULT_URL,
  );
  process.exit(1);
}

const child = spawn(process.execPath, [mcpRemoteBin, url, ...passthrough], {
  stdio: "inherit",
});

child.on("exit", (code) => process.exit(code ?? 0));
child.on("error", (err) => {
  console.error("[simple-mcp] failed to start mcp-remote:", err?.message ?? err);
  process.exit(1);
});
