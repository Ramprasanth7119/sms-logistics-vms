import { expect, test } from "@playwright/test";
import { SHOTS, signIn } from "./helpers";

test.describe("reports and analytics (Phase 9)", () => {
  test("runs a report, drills down, exports to Excel, and shows the analytics dashboard", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "admin@demo.smslogistics.in");
    await page.getByRole("link", { name: "Reports", exact: true }).click();
    await expect(page.getByTestId("report-catalog")).toBeVisible();
    await expect(page.getByTestId("report-table")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/reports.png`, fullPage: true });

    // Vendor P&L → a vendor's vehicles → Vehicle 360 finance.
    await page.getByTestId("report-catalog").getByRole("button", { name: "Vendor P&L" }).click();
    await expect(page).toHaveURL(/report=vendor_pnl/);
    const table = page.getByTestId("report-table");
    await expect(table.locator("thead")).toContainText("Margin");
    await expect(table.locator("thead")).not.toContainText("Active vehicles");
    await expect(table.locator("tfoot")).toContainText("Total");
    await table.locator("tbody tr").first().locator("a").click();
    await expect(page).toHaveURL(/report=vehicle_pnl&vendorId=/);
    await expect(page.getByTestId("report-table").locator("thead")).toContainText("Shared costs");

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Excel / CSV" }).click();
    expect((await download).suggestedFilename()).toMatch(/^vehicle_pnl.*\.csv$/);

    await page.getByTestId("report-table").locator("tbody tr").first().locator("a").click();
    await expect(page).toHaveURL(/vehicles\/view\/?\?id=.*tab=finance/);
    await expect(page.getByTestId("vehicle-pnl")).toBeVisible();

    // Analytics dashboard.
    await page.getByRole("link", { name: "Analytics" }).click();
    await expect(page.getByTestId("profit-waterfall")).toBeVisible();
    await expect(page.getByTestId("route-matrix")).toBeVisible();
    await expect(page.getByTestId("driver-ranking")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/analytics.png`, fullPage: true });
  });
});
