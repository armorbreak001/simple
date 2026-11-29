#!/usr/bin/env node
import { spawnSync } from "child_process";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const cli = join(__dirname, "..", "src", "cli.ts");

// Resolve tsx/esm from this package's own dependencies
let tsxImport;
try {
  const tsxDir = dirname(require.resolve("tsx/package.json"));
  tsxImport = join(tsxDir, "dist", "esm", "index.mjs");
} catch {
  // Fallback: try bare "tsx/esm" (works if tsx is globally installed)
  tsxImport = "tsx/esm";
}

const result = spawnSync(
  process.execPath,
  ["--import", tsxImport, cli, ...process.argv.slice(2)],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
