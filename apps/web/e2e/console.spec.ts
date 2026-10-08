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
  // Every signed-in page keeps the notification stream open, so "network idle" never comes:
  // wait instead until no API request (other than streams) has been in flight for half a second.
  // Requests of the page that is on screen (ones cut off by a navigation may never report back).
  const inFlight = new Map<string, string>();
  // Live streams and background offline sync are not page loading.
  const tracked = (url: string) => url.includes("/api/v1/") && !url.includes("/stream") && !url.includes("/sync/");
  const pathOf = (url: string) => new URL(url).pathname;
  page.on("request", (r) => {
    if (tracked(r.url())) inFlight.set(r.url() + r.method(), pathOf(page.url()));
  });
  const done = (r: { url: () => string; method: () => string }) => inFlight.delete(r.url() + r.method());
  const pending = () => [...inFlight].filter(([, path]) => path === pathOf(page.url())).map(([k]) => k);
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  const settle = async (timeout: number) => {
    const until = Date.now() + timeout;
    let quietSince = 0;
    while (Date.now() < until) {
      if (pending().length === 0) {
        quietSince ||= Date.now();
        if (Date.now() - quietSince >= 500) return true;
      } else quietSince = 0;
      await page.waitForTimeout(100);
    }
    return false;
  };
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("/api/v1/")) errors.push(`${r.status()} ${r.url()}`);
  });

  await page.goto("/login/");
  await page.goto("/forgot-password/");
  await signIn(page, "admin@demo.smslogistics.in");
  // A new page: forget requests of the previous one (prefetches cancelled by navigation).
  const visit = async (path: string) => {
    inFlight.clear();
    await page.goto(path);
  };
  for (const path of ["/organization/users/", "/audit/", "/settings/security/", "/settings/appearance/", "/vehicles/", "/drivers/", "/vendors/", "/customers/", "/suppliers/", "/devices/", "/documents/", "/settings/branches/", "/trips/", "/fuel/", "/finance/", "/finance/?tab=entries", "/billing/", "/billing/?tab=bills", "/billing/?tab=payments", "/billing/?tab=gst", "/alerts/", "/settings/alerts/", "/settings/alerts/?tab=destinations", "/settings/alerts/?tab=channels", "/settings/alerts/?tab=log", "/maintenance/", "/reports/", "/reports/?report=vehicle_pnl", "/analytics/", "/settings/gps/", "/sync/", "/dashboard/"]) {
    await visit(path);
    await page.waitForLoadState("load");
    // The first screen also runs the initial offline download.
    if (!(await settle(path === "/organization/users/" ? 60_000 : 15_000))) throw new Error(`${path} did not settle: ${pending().slice(0, 3).join(", ")}`);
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
