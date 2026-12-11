/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";

/**
 * M8b experiment lab flows (TEST-01). Lab runs are stored in the local dev database; each run
 * gets a unique title so its definition (and id) is new. Two lab starts per suite run (the
 * per-workspace limit is 10 per hour).
 */
type Role = "viewer" | "analyst" | "admin";

async function signIn(page: Page, role: Role) {
  await page.goto("/login");
  await page.getByRole("button", { name: `Sign in as ${role}` }).click();
  await page.waitForURL((u) => u.pathname === "/");
  await expect(page.getByText(`Role: ${role}`)).toBeVisible();
}

async function api(page: Page, method: string, path: string, body?: unknown) {
  const origin = new URL(page.url()).origin;
  const r = await page.request.fetch(`/api/v1${path}`, {
    method,
    headers: { origin, ...(body ? { "content-type": "application/json" } : {}) },
    data: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
}

const unique = (label: string) => `${label} ${Date.now().toString(36)}`;

test("analyst runs a small lab experiment from the form and reads the results", async ({
  page,
}) => {
  await signIn(page, "analyst");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Experiments", exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Experiments" })).toBeVisible();
  await page.getByLabel("Requests per seed").fill("200");
  await page.getByLabel("Seeds (comma separated)").fill("1, 2");
  await page.getByLabel("Title (optional)").fill(unique("E2E lab run"));
  await page.getByRole("button", { name: "Run experiment" }).click();
  await page.waitForURL(/\/experiments\/exp_lab_normal_[0-9a-f]{12}$/);
  await expect(
    page.getByRole("heading", { name: "Results per arm (mean over seeds)" }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("completed", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Authorization uplift" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Contribution uplift" })).toBeVisible();
  await expect(
    page.getByRole("img", { name: /Requests authorized, arm − baseline/ }),
  ).toBeVisible();

  const csvHref = await page.getByRole("link", { name: "Download CSV" }).getAttribute("href");
  const csv = await page.request.get(csvHref!);
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toMatch(/text\/csv/);
  expect((await csv.text()).trim().split("\n")).toHaveLength(1 + 2 * 2); // header + arms × seeds
});

test("analyst cancels a running experiment; it stays on record as cancelled", async ({ page }) => {
  await signIn(page, "analyst");
  const start = await api(page, "POST", "/experiments", {
    scenario_id: "normal",
    size: 5_000,
    seeds: [1, 2, 3],
    arms: [
      { strategy: "static_failover" },
      { strategy: "least_cost" },
      { strategy: "highest_approval" },
      { strategy: "expected_contribution" },
    ],
    title: unique("E2E cancel"),
  });
  expect(start.status).toBe(202);
  await page.goto(`/experiments/${start.body.experiment_id}`);
  await expect(page.getByRole("heading", { name: "Running" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel run" }).click();
  await expect(page.getByText(/This run ended as/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("cancelled", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/This run ended as/)).toContainText("cancelled");
});

test("viewer reads experiments but cannot start one (UI and server)", async ({ page }) => {
  await signIn(page, "viewer");
  await page.goto("/experiments");
  await expect(page.getByText(/Your role \(viewer\) can read experiments/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Run experiment" })).toHaveCount(0);
  const r = await api(page, "POST", "/experiments", {
    scenario_id: "normal",
    size: 200,
    seeds: [1],
    arms: [{ strategy: "static_failover" }, { strategy: "least_cost" }],
  });
  expect(r.status).toBe(403);
});

test("reference experiment A opens from the list and from the overview north star", async ({
  page,
}) => {
  await signIn(page, "viewer");
  await page.goto("/experiments");
  await page.getByRole("link", { name: "A. Baseline strategy comparison" }).click();
  await expect(page.getByText("precomputed reference")).toBeVisible();
  await expect(page.getByText("npm run experiment -- run a_baseline").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Contribution uplift" })).toBeVisible();

  await page.goto("/");
  const kpi = page.getByRole("link", { name: /Incremental contribution \/ 1,000 requests/ });
  await expect(kpi).toContainText("exp_a_baseline_");
  await kpi.click();
  await page.waitForURL(/\/experiments\/exp_a_baseline_/);
});
