import { expect, test } from "@playwright/test";
import { SHOTS, signIn } from "./helpers";

test.describe("fuel (Phase 5)", () => {
  test("efficiency, recording a fill, approval and anomaly review", async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page, "admin@demo.smslogistics.in");
    await page.getByRole("link", { name: "Fuel & mileage" }).click();
    await expect(page.getByText("Mileage (km/l)")).toBeVisible();
    await expect(page.getByTestId("vehicle-ranking").locator("tbody tr").first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/fuel-efficiency.png`, fullPage: true });

    await page.getByRole("button", { name: "Record fuel" }).click();
    const dialog = page.getByRole("dialog");
    const vehicle = dialog.getByLabel("Vehicle");
    await vehicle.selectOption({ index: 1 });
    await dialog.getByLabel("Litres").fill("120");
    await dialog.getByLabel("Price per litre (₹)").fill("92.40");
    await dialog.getByLabel("Fuel station").fill("IOCL E2E");
    await expect(dialog.getByText("Calculated: ₹11088.00")).toBeVisible();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/Fuel recorded/)).toBeVisible();

    await page.getByRole("tab", { name: /Fuel records/ }).click();
    // Earlier runs may have approved every pending fill; the fill above is listed under All.
    await page.getByRole("radio", { name: "All" }).click();
    await expect(page.getByTestId("fuel-records")).toBeVisible();
    const approve = page.getByTestId("fuel-records").getByRole("button", { name: "Approve" }).first();
    if (await approve.isVisible()) {
      await approve.click();
      await expect(page.getByText("Approved").first()).toBeVisible();
    }
    await page.screenshot({ path: `${SHOTS}/fuel-records.png` });

    await page.getByRole("tab", { name: /Anomalies/ }).click();
    // Repeated runs resolve the seeded anomalies one by one; with none left, the empty state shows.
    await expect(page.getByTestId("fuel-anomalies").or(page.getByText("No anomalies"))).toBeVisible();
    const resolve = page.getByTestId("fuel-anomalies").getByRole("button", { name: "Resolve" }).first();
    if (await resolve.isVisible()) {
      await resolve.click();
      await page.getByRole("dialog").getByLabel("Details").fill("Checked with the driver: sensor cable loose");
      await page.getByRole("dialog").getByRole("button", { name: "Resolve" }).click();
      await expect(page.getByText("Anomaly resolved")).toBeVisible();
    }
    await page.screenshot({ path: `${SHOTS}/fuel-anomalies.png` });
  });
});
