import { defineConfig, devices } from "@playwright/test";

/**
 * M7b browser tests: the real console (production build, `next start`) against the local dev
 * database seeded by `npm run db:seed` (demo users, synthetic merchant). The tests add live
 * simulation traffic to the `run_live_simulation` run; they never touch populate runs.
 * Serial on purpose: the outage test changes this server's in-memory breaker state.
 */
const PORT = 3200;
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run build && npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
