import { expect, test } from "@playwright/test";
import { SHOTS, setAppearance, signIn } from "./helpers";

test("appearance choices apply instantly and persist", async ({ page }) => {
  await signIn(page, "admin@demo.smslogistics.in");
  await page.goto("/settings/appearance/");
  await page.getByRole("radio", { name: "Teal" }).click();
  await page.getByRole("radio", { name: "Glow" }).click();
  await page.getByRole("radio", { name: "Dark" }).click();

  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-accent", "teal");
  await expect(html).toHaveAttribute("data-effects", "glow");
  await expect(html).toHaveClass(/dark/);
  await page.screenshot({ path: `${SHOTS}/appearance-dark-teal-glow.png`, fullPage: true });

  await page.reload();
  await expect(html).toHaveAttribute("data-accent", "teal");
  await expect(html).toHaveClass(/dark/);

  await page.goto("/dashboard/");
  await expect(page.getByText("Organization activity")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/dashboard-dark-teal-glow.png`, fullPage: true });
});

test("light sidebar and compact density", async ({ page }) => {
  await page.goto("/login/");
  await setAppearance(page, { accent: "indigo", effects: "subtle", sidebar: "light", density: "compact" }, "light");
  await signIn(page, "admin@demo.smslogistics.in");
  await expect(page.locator("html")).toHaveAttribute("data-sidebar", "light");
  await page.screenshot({ path: `${SHOTS}/dashboard-light-indigo-lightsidebar.png`, fullPage: true });
  await setAppearance(page, { accent: "navy", effects: "subtle", sidebar: "brand", density: "comfortable" }, "light");
});
