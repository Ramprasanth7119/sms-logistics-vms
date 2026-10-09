import { expect, test } from "@playwright/test";
import { SHOTS, setAppearance, signIn } from "./helpers";

test.describe("fleet (Phase 2)", () => {
  test("fleet page: summary, filters, cards and table", async ({ page }) => {
    await signIn(page, "admin@demo.smslogistics.in");
    await page.getByRole("link", { name: "Vehicles", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Fleet" })).toBeVisible();
    await expect(page.getByText("On trip").first()).toBeVisible();
    await expect(page.locator('a[href*="/vehicles/view"]').first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/fleet-cards.png`, fullPage: false });

    await page.getByRole("radio", { name: /Maintenance/ }).click();
    await expect(page.getByText("Maintenance").first()).toBeVisible();
    await page.getByRole("radio", { name: /^All/ }).click();

    await page.getByRole("button", { name: "Table view" }).click();
    await expect(page.getByRole("columnheader", { name: "Vehicle" })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/fleet-table.png` });
    await page.getByRole("button", { name: "Cards view" }).click();
  });

  test("Vehicle 360 shows details, driver history and documents", async ({ page }) => {
    await signIn(page, "admin@demo.smslogistics.in");
    await page.goto("/vehicles/");
    await page.locator('a[href*="/vehicles/view"]').first().click();
    await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
    await expect(page.getByText("Specifications")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/vehicle-360.png`, fullPage: true });

    await page.getByRole("tab", { name: "Documents" }).click();
    await expect(page.getByText(/Registration certificate|Insurance/).first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/vehicle-360-documents.png`, fullPage: true });

    await page.getByRole("tab", { name: "Driver" }).click();
    await expect(page.getByText("Assignment history")).toBeVisible();
    await page.getByRole("tab", { name: "Maintenance", exact: true }).click();
    await expect(page.getByText("Service plans")).toBeVisible();
  });

  test("adds a vehicle with registration validation", async ({ page }) => {
    await signIn(page, "fleet@demo.smslogistics.in");
    await page.goto("/vehicles/");
    await page.getByRole("button", { name: "Add vehicle" }).click();
    const reg = `TN 37 E ${String(Date.now()).slice(-4)}`;
    await page.getByRole("dialog").getByLabel("Registration number").fill("XX12AB1234");
    await expect(page.getByText(/not an Indian state code/)).toBeVisible();
    await page.getByRole("dialog").getByLabel("Registration number").fill(reg);
    await page.getByRole("dialog").getByLabel("Vendor").selectOption({ label: "MRF" });
    await page.getByRole("dialog").getByLabel("Make").fill("Tata");
    await page.getByRole("dialog").getByLabel("Model").fill("Signa 4825.TK");
    await page.getByRole("button", { name: "Add vehicle" }).last().click();
    await expect(page.getByText(`Vehicle ${reg.replace(/\s/g, "")} added`)).toBeVisible();
  });

  test("drivers master–detail with documents", async ({ page }) => {
    await signIn(page, "admin@demo.smslogistics.in");
    await page.getByRole("link", { name: "Drivers", exact: true }).click();
    await expect(page.getByText("Total drivers")).toBeVisible();
    await expect(page.getByText("Documents & compliance")).toBeVisible();
    await expect(page.getByText("Driving licence").first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/drivers.png`, fullPage: false });
  });

  test("compliance page and global search", async ({ page }) => {
    await signIn(page, "admin@demo.smslogistics.in");
    await page.getByRole("link", { name: "Documents & compliance", exact: true }).click();
    await expect(page.getByText("Vehicles with expired documents")).toBeVisible();
    await expect(page.getByRole("cell").first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/compliance.png`, fullPage: true });

    await page.getByRole("combobox", { name: /Search vehicles/ }).fill("TN");
    await expect(page.getByRole("option").first()).toBeVisible();
    await page.getByRole("combobox", { name: /Search vehicles/ }).press("Enter");
    await expect(page).toHaveURL(/\/vehicles\/view\/?\?id=/);
  });

  test("dashboard fleet section in dark mode", async ({ page }) => {
    await page.goto("/login/");
    await setAppearance(page, { accent: "navy", effects: "glow", sidebar: "brand", density: "comfortable" }, "dark");
    await signIn(page, "admin@demo.smslogistics.in");
    await expect(page.getByRole("heading", { name: "Fleet status" })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/dashboard-phase2-dark.png`, fullPage: true });
    await page.goto("/vehicles/");
    await expect(page.locator('a[href*="/vehicles/view"]').first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/fleet-cards-dark.png` });
    await setAppearance(page, { accent: "navy", effects: "subtle", sidebar: "brand", density: "comfortable" }, "light");
  });

  test("vendor admin sees only their vendor's fleet", async ({ page }) => {
    await signIn(page, "mrf.admin@demo.smslogistics.in");
    await page.goto("/vehicles/");
    await expect(page.locator('a[href*="/vehicles/view"]').first()).toBeVisible();
    const vendorNames = await page.locator('a[href*="/vehicles/view"] dd').allTextContents();
    expect(vendorNames.filter((n) => ["Milk", "Apollo", "Saint Tobin"].includes(n))).toEqual([]);
    await expect(page.getByRole("button", { name: "Add vendor" })).toHaveCount(0);
  });
});
