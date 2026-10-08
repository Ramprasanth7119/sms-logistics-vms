import { expect, test } from "@playwright/test";
import { SHOTS, signIn } from "./helpers";

test.describe("sign-in", () => {
  test("sends signed-out visitors to the sign-in page", async ({ page }) => {
    await page.goto("/dashboard/");
    await expect(page).toHaveURL(/\/login\/?\?next=/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/login.png`, fullPage: true });
  });

  test("shows a clear error for wrong credentials", async ({ page }) => {
    await page.goto("/login/");
    await page.getByLabel("Work email").fill("admin@demo.smslogistics.in");
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "email or password is incorrect" })).toBeVisible();
  });

  test("signs in, keeps the session across a reload, and signs out", async ({ page }) => {
    await signIn(page, "admin@demo.smslogistics.in");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Asha");
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard\/?$/);
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/dashboard/");
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe("dashboard and navigation", () => {
  test("tenant admin sees live figures, the activity chart and admin pages", async ({ page }) => {
    await signIn(page, "admin@demo.smslogistics.in");
    await expect(page.getByRole("main").getByText("Vendors", { exact: true })).toBeVisible();
    await expect(page.getByText("Organization activity")).toBeVisible();
    await expect(page.locator(".recharts-surface").first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/dashboard-light.png`, fullPage: true });

    // The chart offers an accessible table view.
    await page.getByRole("button", { name: "Table" }).click();
    await expect(page.getByRole("table").first()).toContainText("Sign-in & security");

    await page.getByRole("link", { name: "Users & access" }).click();
    await expect(page.getByRole("heading", { name: "Users & access" })).toBeVisible();
    await expect(page.getByRole("cell", { name: /^Karthik Subramanian/ })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/users.png`, fullPage: true });

    await page.getByRole("button", { name: "Add user" }).click();
    await expect(page.getByRole("dialog")).toContainText("Add a user");
    await page.screenshot({ path: `${SHOTS}/invite-dialog.png` });
    await page.keyboard.press("Escape");

    await page.getByRole("link", { name: "Audit log" }).click();
    await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "signed in" }).first()).toBeVisible();
  });

  test("vendor admin sees only what the role allows", async ({ page }) => {
    await signIn(page, "mrf.admin@demo.smslogistics.in");
    await expect(page.getByRole("link", { name: "Users & access" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Audit log" })).toHaveCount(0);
    await page.getByRole("link", { name: "Users & access" }).click();
    await expect(page.getByRole("cell", { name: /^Asha Raman/ })).toHaveCount(0);
    await expect(page.getByText("MRF").first()).toBeVisible();
  });
});
