import { expect, test } from "@playwright/test";
import { SHOTS, signIn } from "./helpers";

test.describe("maintenance and compliance (Phase 8)", () => {
  test("service schedule, a work order from plan to completion, tyres, and the expiry calendar", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "fleet@demo.smslogistics.in");
    await page.getByRole("link", { name: "Maintenance", exact: true }).click();
    await expect(page.getByTestId("maintenance-plans")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/maintenance.png`, fullPage: true });

    // A work order for the first due plan, with parts and labour, completed.
    await page.getByTestId("maintenance-plans").getByRole("button", { name: "Work order" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Part" }).click();
    await dialog.getByLabel("Description").last().fill("Oil filter");
    await dialog.getByLabel("Unit cost").last().fill("650");
    await dialog.getByRole("button", { name: "Labour" }).click();
    await dialog.getByLabel("Unit cost").last().fill("800");
    await expect(dialog.getByText("Subtotal ₹1,450")).toBeVisible();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/Work order WO-\d{5} created/)).toBeVisible();

    await page.getByTestId("work-orders").locator("li button").first().click();
    const sheet = page.getByTestId("work-order-sheet");
    await expect(sheet.getByTestId("work-order-lines")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/work-order.png` });
    await sheet.getByRole("button", { name: "Complete" }).click();
    await page.getByRole("dialog").filter({ hasText: /^Complete WO-/ }).getByRole("button", { name: "Complete" }).click();
    await expect(page.getByText(/WO-\d{5} completed/)).toBeVisible();
    await page.keyboard.press("Escape");

    // Tyres to watch.
    await expect(page.getByTestId("components")).toBeVisible();

    // Compliance: expiry heatmap.
    await page.getByRole("link", { name: "Documents" }).click();
    await expect(page.getByTestId("expiry-heatmap")).toBeVisible();
    await expect(page.getByTestId("next-expiries").locator("li").first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/compliance-calendar.png`, fullPage: true });
  });
});
