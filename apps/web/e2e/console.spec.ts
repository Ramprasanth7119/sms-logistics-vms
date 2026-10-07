import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/** Guards against React/Base UI warnings and failed requests slipping into the main screens. */
test("main screens render without console errors", async ({ page }) => {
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
  for (const path of ["/organization/users/", "/audit/", "/settings/security/", "/settings/appearance/", "/vehicles/", "/drivers/", "/vendors/", "/customers/", "/suppliers/", "/devices/", "/documents/", "/settings/branches/", "/dashboard/"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  expect(errors).toEqual([]);
});
