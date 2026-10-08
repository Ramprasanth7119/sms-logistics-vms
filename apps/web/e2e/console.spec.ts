import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/** Guards against React/Base UI warnings and failed requests slipping into the main screens. */
test("main screens render without console errors", async ({ page }) => {
  test.setTimeout(180_000); // twenty-five screens
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("/api/v1/")) errors.push(`${r.status()} ${r.url()}`);
  });

  await page.goto("/login/");
  await page.goto("/forgot-password/");
  await signIn(page, "admin@vone.demo");
  for (const path of ["/organization/users/", "/audit/", "/settings/security/", "/settings/appearance/", "/vehicles/", "/drivers/", "/vendors/", "/customers/", "/suppliers/", "/devices/", "/documents/", "/settings/branches/", "/trips/", "/fuel/", "/finance/", "/finance/?tab=entries", "/billing/", "/billing/?tab=bills", "/billing/?tab=payments", "/billing/?tab=gst", "/settings/gps/", "/sync/", "/dashboard/"]) {
    await page.goto(path);
    // The first screen also runs the initial offline download.
    await page.waitForLoadState("networkidle", { timeout: path === "/organization/users/" ? 60_000 : 15_000 }).catch(() => {
      throw new Error(`${path} did not settle`);
    });
  }
  // Map screens keep loading tiles as they render; wait for the map instead of an idle network.
  await page.goto("/geofences/");
  await page.getByTestId("map").and(page.locator("[data-ready=true]")).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  // The live map keeps an event stream open, so the network never goes idle.
  await page.goto("/tracking/");
  await page.getByTestId("live-vehicle").first().waitFor();
  await page.waitForTimeout(2000);
  expect(errors).toEqual([]);
});
