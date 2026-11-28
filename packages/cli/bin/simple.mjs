#!/usr/bin/env node
import { register } from "node:module";
import { pathToFileURL } from "node:url";

// Register tsx for TypeScript imports
try {
  register("tsx/esm", pathToFileURL("./"));
} catch {
  console.error("Error: tsx is required. Run: npm i -g tsx");
  process.exit(1);
}

const { main } = await import("../src/cli.ts");
main();
