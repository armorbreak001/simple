import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/core/src/**/*.test.ts",
      "workers/relay/src/**/*.test.ts",
      "workers/directory/src/**/*.test.ts",
      "workers/lighthouse/src/**/*.test.ts",
      "agent/**/*.test.ts",
      "packages/extension/src/**/*.test.ts",
    ],
  },
});
