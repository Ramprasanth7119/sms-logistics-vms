import { expect, type Page, test } from "@playwright/test";

/**
 * MRF workflows against the real data, read-only: nothing is saved (the import stops at the
 * preview, the load dialog is closed without submitting). Needs a running app and
 *   E2E_EMAIL / E2E_PASSWORD   an MRF admin account
 * Run: E2E_EMAIL=… E2E_PASSWORD=… npx playwright test e2e/mrf.spec.ts --project=desktop
 */

const EMAIL = process.env.E2E_EMAIL ?? "";
const PASSWORD = process.env.E2E_PASSWORD ?? "";
const BOOKING_FILE = process.env.E2E_BOOKING_FILE ?? "C:/Users/hp/Documents/Today Booking.xlsx";

test.skip(!EMAIL || !PASSWORD, "Set E2E_EMAIL and E2E_PASSWORD");

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(dashboard|board)/, { timeout: 60_000 });
}

/** Console errors and failed API calls on the page (401s during sign-in are expected). */
function watch(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/401|Unauthorized/.test(m.text()) && problems.push(`console: ${m.text()}`));
  page.on("response", (r) => r.url().includes("/api/v1/") && r.status() >= 500 && problems.push(`${r.status()} ${r.url()}`));
  return problems;
}

test.describe("MRF daily work", () => {
  test("sign in, dashboard from real data, sign out", async ({ page }) => {
    const problems = watch(page);
    await signIn(page);
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: /Fleet Intelligence/ })).toBeVisible();
    await expect(page.getByRole("region", { name: "Revenue vs expenses" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("region", { name: "Fleet status" }).getByText("working now")).toBeVisible({ timeout: 60_000 });
    // The live status links to the board
    await page.getByRole("region", { name: "Fleet status" }).getByRole("button", { name: /Available/ }).click();
    await expect(page).toHaveURL(/\/board\?status=available/);
    // Sign out, then a protected page sends you back to sign in
    await page.getByRole("button", { name: /SMS Logistics Ad|Account|Profile/i }).first().click();
    await page.getByRole("menuitem", { name: /Sign out/ }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
    await page.goto("/vehicles");
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
    expect(problems).toEqual([]);
  });

  test("vehicles: search, documents status, Vehicle 360 sections", async ({ page }) => {
    const problems = watch(page);
    await signIn(page);
    await page.goto("/vehicles");
    await expect(page.getByText("Documents need attention")).toBeVisible({ timeout: 60_000 });
    await page.getByPlaceholder("Search vehicles…").fill("TN36BS9347");
    await expect(page.getByRole("link", { name: "TN 36 BS 9347" }).first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "TN 36 BS 9347" }).first().click();
    await expect(page).toHaveURL(/\/vehicles\/view\?id=/);
    for (const tab of ["Overview", "Drivers & assignments", "Trips", "Fuel", "Expenses & revenue", "Maintenance", "Documents & compliance", "Performance"]) {
      await expect(page.getByRole("tab", { name: tab })).toBeVisible();
    }
    await page.getByRole("tab", { name: "Documents & compliance" }).click();
    await expect(page.getByText(/Upload, replace or download/)).toBeVisible();
    await page.getByRole("tab", { name: "Performance" }).click();
    await expect(page.getByText("Trips completed")).toBeVisible({ timeout: 60_000 });
    expect(problems).toEqual([]);
  });

  test("board: a free truck loads with its default driver, or a replacement for this trip", async ({ page }) => {
    const problems = watch(page);
    await signIn(page);
    await page.goto("/board?status=available");
    const load = page.getByRole("button", { name: /^Load$/ }).first();
    await expect(load).toBeVisible({ timeout: 60_000 });
    await load.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Driver for this trip")).toBeVisible();
    await expect(dialog.getByText("(default)")).toBeVisible();
    await expect(dialog.getByText(/default driver/)).toBeVisible();
    await page.keyboard.press("Escape"); // nothing submitted
    expect(problems).toEqual([]);
  });

  test("Excel import: preview, mapping and validation without saving", async ({ page }) => {
    const problems = watch(page);
    let committed = false;
    page.on("request", (r) => {
      if (r.url().includes("/imports/run") && (r.postData() ?? "").includes('"mode":"commit"')) committed = true;
    });
    await signIn(page);
    await page.goto("/imports");
    await expect(page.getByRole("heading", { name: "Data import & documents" })).toBeVisible();
    await page.setInputFiles('input[type="file"]', BOOKING_FILE);
    await expect(page.getByText("What is in this sheet?")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("combobox", { name: "Data type" })).toHaveValue("bookings");
    await page.getByRole("button", { name: /Map columns/ }).click();
    await expect(page.getByText("Vehicle number").first()).toBeVisible();
    await page.getByRole("button", { name: /Check the rows/ }).click();
    await expect(page.getByText(/Preview only — nothing has been saved/)).toBeVisible({ timeout: 120_000 });
    await page.getByRole("button", { name: "Finish without importing" }).click();
    await expect(page.getByText("Drop the file here")).toBeVisible();
    expect(committed).toBe(false);
    expect(problems).toEqual([]);
  });
});
