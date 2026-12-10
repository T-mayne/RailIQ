/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";

/** M7b core console flows (TEST-01). Synthetic data and simulated processors only. */

type Role = "viewer" | "analyst" | "admin";

async function signIn(page: Page, role: Role) {
  await page.goto("/login");
  await page.getByRole("button", { name: `Sign in as ${role}` }).click();
  await page.waitForURL((u) => u.pathname === "/");
  await expect(page.getByText(`Role: ${role}`)).toBeVisible();
}

/** Same-origin API call with the page's session cookie (cookie mutations need an Origin). */
async function api(page: Page, method: string, path: string, body?: unknown, key?: string) {
  const origin = new URL(page.url()).origin;
  const r = await page.request.fetch(`/api/v1${path}`, {
    method,
    headers: {
      origin,
      ...(body ? { "content-type": "application/json" } : {}),
      ...(key ? { "idempotency-key": key } : {}),
    },
    data: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status(), body: await r.json() };
}

for (const role of ["viewer", "analyst", "admin"] as const) {
  test(`${role}: sign in → overview → drill down → payment trace`, async ({ page }) => {
    await signIn(page, role);
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await page.getByTitle("Open the matching transactions").first().click();
    await page.waitForURL(/\/transactions/);
    await expect(page.getByRole("heading", { level: 1, name: "Transactions" })).toBeVisible();
    await page.locator('a[href^="/transactions/pay_"]').first().click();
    await expect(page.getByRole("heading", { name: "Canonical payment" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Timeline/ })).toBeVisible();
  });
}

test("viewer cannot use mutations (disabled in the UI and refused by the server)", async ({
  page,
}) => {
  await signIn(page, "viewer");
  await page.goto("/processors");
  await expect(page.getByRole("button", { name: "Start condition" })).toBeDisabled();
  await page.goto("/simulator");
  await expect(page.getByRole("button", { name: "Submit payment" })).toBeDisabled();
  await page.goto("/routing");
  await expect(page.getByRole("button", { name: "Save as draft" })).toBeDisabled();

  const cond = await api(page, "POST", "/simulation/conditions", {
    provider: "psp_a",
    preset: "outage",
    duration_s: 60,
  });
  expect(cond.status).toBe(403);
  const pay = await api(
    page,
    "POST",
    "/payments",
    {
      order_id: "order_e2e_viewer",
      amount_minor: 1000,
      currency: "USD",
      credential_id: "cred_000004",
    },
    `e2e_viewer_${Date.now()}`,
  );
  expect(pay.status).toBe(403);
  const draft = await api(page, "POST", "/routing/policies", { strategy: "least_cost" });
  expect(draft.status).toBe(403);
});

test("analyst may draft but not activate a policy or control the simulation", async ({ page }) => {
  await signIn(page, "analyst");
  const list = await api(page, "GET", "/routing/policies");
  expect(list.status).toBe(200);
  const active = (list.body.data as Array<{ policy_id: string; status: string }>).find(
    (p) => p.status === "active",
  )!;
  expect((await api(page, "POST", `/routing/policies/${active.policy_id}/activate`)).status).toBe(
    403,
  );
  expect(
    (await api(page, "POST", "/simulation/conditions", { provider: "psp_a", preset: "slow" }))
      .status,
  ).toBe(403);
  await page.goto("/routing");
  await expect(page.getByRole("button", { name: "Save as draft" })).toBeEnabled();
});

test("simulator: scenario payment end to end, then capture", async ({ page }) => {
  await signIn(page, "analyst");
  await page.goto("/simulator");
  const form = page.getByRole("form", { name: "Simulated payment" });

  await form.getByLabel("Scenario").selectOption("insufficient_funds");
  await form.getByRole("button", { name: "Submit payment" }).click();
  await expect(page.getByLabel("API calls")).toContainText("POST /payments → ");
  await expect(page.getByRole("heading", { name: /Result/ })).toContainText("failed");
  await expect(page.locator("[aria-live=polite]")).toContainText("insufficient funds");

  // "normal" has no injected outcome, so the synthetic world may decline it. Submit up to five
  // and require one authorization, so the capture step is always exercised.
  await form.getByLabel("Scenario").selectOption("normal");
  const result = page.getByRole("heading", { name: /Result/ });
  let authorized = false;
  for (let i = 0; i < 5 && !authorized; i++) {
    await form.getByRole("button", { name: "Submit payment" }).click();
    await expect(form.getByRole("button", { name: "Submit payment" })).toBeEnabled();
    await expect(result).toContainText(/authorized|failed|unknown|requires_action/);
    authorized = (await result.textContent())?.includes("authorized") ?? false;
  }
  expect(authorized, "one of five normal payments authorized").toBe(true);
  await page.getByRole("button", { name: "Capture" }).click();
  await expect(result).toContainText("captured");

  await form.getByLabel("Scenario").selectOption("duplicate_submission");
  await form.getByRole("button", { name: "Submit payment" }).click();
  await expect(page.getByLabel("API calls")).toContainText("same payment returned: replay");
});

test("admin: an outage started in the console changes real routing decisions", async ({ page }) => {
  await signIn(page, "admin");
  // A credential whose current best route is PSP A (from the real preview endpoint).
  const creds = (await api(page, "GET", "/credentials?status=active&limit=200")).body
    .data as Array<{
    credential_id: string;
  }>;
  let credential: string | undefined;
  for (const c of creds) {
    const p = await api(page, "POST", "/routing/preview", {
      credential_id: c.credential_id,
      amount_minor: 5000,
      currency: "USD",
    });
    if (p.body.selection?.selected === "psp_a") {
      credential = c.credential_id;
      break;
    }
  }
  expect(credential, "a credential that currently routes to PSP A").toBeDefined();

  await page.goto("/processors");
  await page.getByRole("combobox", { name: "Processor", exact: true }).selectOption("psp_a");
  await page.getByRole("combobox", { name: "Condition" }).selectOption("outage");
  await page.getByRole("button", { name: "Start condition" }).click();
  await expect(page.getByRole("status")).toContainText("Audited");

  let last = "";
  for (let i = 0; i < 40; i++) {
    const k = `e2e_outage_${Date.now()}_${i}`;
    const r = await api(
      page,
      "POST",
      "/payments",
      { order_id: `order_${k}`, amount_minor: 5000, currency: "USD", credential_id: credential },
      k,
    );
    last = r.body.id;
  }
  const trace = (await api(page, "GET", `/payments/${last}/trace`)).body;
  const decision = trace.routing_decisions[0];
  expect(decision.selected_processor).not.toBe("psp_a");
  expect(decision.excluded).toContainEqual(
    expect.objectContaining({ processor_id: "psp_a", reason: "health_blocked" }),
  );

  const audit = (await api(page, "GET", "/audit?limit=20")).body.data as Array<{ action: string }>;
  expect(audit.map((a) => a.action)).toContain("simulation.condition.start");

  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page.getByRole("status")).toContainText(/[Cc]leared/);
});

test("keyboard: skip link, focusable navigation and named controls", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/analytics");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#content$/);

  // Navigation is reachable by keyboard alone.
  await page.goto("/");
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    if ((await page.evaluate(() => document.activeElement?.textContent?.trim())) === "Processors")
      break;
  }
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/processors/);

  // Every form control on each M7b screen has an accessible name.
  for (const path of ["/processors", "/routing", "/analytics", "/simulator"]) {
    await page.goto(path);
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll("input:not([type=hidden]), select, textarea, button")]
        .filter((el) => {
          const e = el as HTMLInputElement;
          const label = e.labels && e.labels.length > 0;
          const aria = e.getAttribute("aria-label") || e.getAttribute("aria-labelledby");
          const text = el.tagName === "BUTTON" && (el.textContent ?? "").trim().length > 0;
          return !(label || aria || text);
        })
        .map((el) => el.outerHTML.slice(0, 80)),
    );
    expect(unnamed, `unnamed controls on ${path}`).toEqual([]);
  }
});
