// The end-to-end suite: the real app, one at a time. Apart from the unit
// tests (`pnpm test`), which never see these files.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["**/*.e2e.ts"],
    environment: "node",
    // One app on screen at a time; each file starts its own.
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 90_000,
    globalSetup: ["./harness/global-setup.ts"],
    retry: process.env.CI ? 1 : 0,
  },
});
