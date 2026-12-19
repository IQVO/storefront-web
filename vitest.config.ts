import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "~": new URL("./app", import.meta.url).pathname } },
  test: {
    environment: "jsdom",
    // Property tests (*.prop.test.*) run FC_RUNS cases each: 200 by default, 2000 in CI, 50000 nightly (see app/test/fc.ts).
    testTimeout: Number(process.env["FC_RUNS"]) > 1000 ? 30 * 60_000 : 5_000,
    setupFiles: ["./app/test/setup.ts"],
    include: ["app/**/*.test.{ts,tsx}", "server/**/*.test.ts", "scripts/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["app/lib/**", "app/components/**", "app/routes/**"],
      exclude: ["**/*.test.*"],
      thresholds: { lines: 90, functions: 85, statements: 88, branches: 70 },
    },
  },
});
