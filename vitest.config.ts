import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // `server-only` throws outside React Server Components; tests may import server modules.
    alias: {
      "server-only": fileURLToPath(
        new URL("./tests/fixtures/server-only-stub.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    // The Postgres suites share one database; run files one at a time when it is enabled.
    fileParallelism: !process.env.TEST_DATABASE_URL,
  },
});
