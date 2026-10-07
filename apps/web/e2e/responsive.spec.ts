import { expect, test } from "@playwright/test";
import { SHOTS, signIn } from "./helpers";

test("works on a phone: drawer navigation and stacked layout", async ({ page }) => {
  await signIn(page, "admin@vone.demo");
  await page.screenshot({ path: `${SHOTS}/mobile-dashboard.png`, fullPage: true });
  // No horizontal scrolling on a phone.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("link", { name: "Users & access" }).click();
  await expect(page.getByRole("heading", { name: "Users & access" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/mobile-users.png`, fullPage: true });

  await page.goto("/vehicles/");
  await expect(page.locator('a[href*="/vehicles/view"]').first()).toBeVisible();
  const fleetOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(fleetOverflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/mobile-fleet.png`, fullPage: false });
  await page.goto("/drivers/");
  await page.locator("ul button").first().click();
  await expect(page.getByText("Documents & compliance")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/mobile-driver.png`, fullPage: false });

  await page.setViewportSize({ width: 915, height: 412 });
  await page.screenshot({ path: `${SHOTS}/mobile-landscape-users.png` });
});
