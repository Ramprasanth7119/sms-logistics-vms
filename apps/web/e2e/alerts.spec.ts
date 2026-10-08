import { expect, test } from "@playwright/test";
import { SHOTS, signIn } from "./helpers";

test.describe("alerts (Phase 7)", () => {
  test("bell, alert list and detail, rules, channels and the vehicle's alert settings", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "admin@demo.smslogistics.in");

    // Notification bell with the user's in-app notifications.
    const bell = page.getByTestId("notification-bell");
    await expect(bell).toBeVisible();
    await bell.click();
    await expect(page.getByTestId("notification-list")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/alerts-bell.png` });
    await page.getByRole("link", { name: "All alerts" }).click();

    // Alert list, filters and detail.
    await expect(page.getByRole("heading", { name: "Alerts", level: 1 })).toBeVisible();
    await expect(page.getByTestId("alert-list")).toBeVisible();
    await expect(page.getByTestId("alerts-by-type")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/alerts.png`, fullPage: true });
    await page.getByTestId("alert-list").locator("li button").first().click();
    const sheet = page.getByTestId("alert-sheet");
    await expect(sheet.getByText("Timeline")).toBeVisible();
    await expect(sheet.getByTestId("alert-deliveries").or(sheet.getByText("Nobody was notified"))).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/alert-detail.png` });
    const ack = sheet.getByRole("button", { name: "Acknowledge" });
    if (await ack.isVisible()) {
      await sheet.getByLabel("Note (optional)").fill("Called the driver");
      await ack.click();
      await expect(page.getByText("Alert acknowledged")).toBeVisible();
    }
    await page.keyboard.press("Escape");

    // Rules: a custom rule from the builder.
    await page.goto("/settings/alerts/");
    await expect(page.getByTestId("builtin-rules")).toBeVisible();
    await page.getByRole("button", { name: "New rule" }).click();
    const dialog = page.getByRole("dialog");
    const name = `E2E speeding on trip ${Date.now()}`;
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Condition" }).click();
    await dialog.getByLabel("For at least (seconds)").fill("45");
    await dialog.getByLabel("Telegram").check();
    await page.screenshot({ path: `${SHOTS}/alert-rule-editor.png` });
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Alert rule saved")).toBeVisible();
    await expect(page.getByTestId("custom-rules").getByText(name)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/alert-rules.png`, fullPage: true });
    // Leave no test rules behind.
    await page.getByRole("button", { name: `Delete ${name}` }).click();
    await expect(page.getByTestId("custom-rules").getByText(name)).toHaveCount(0);

    // Channels and the delivery log.
    await page.getByRole("tab", { name: "Channels & quiet hours" }).click();
    await expect(page.getByTestId("channel-whatsapp").getByText("Configured")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/alert-channels.png`, fullPage: true });
    await page.getByRole("tab", { name: "Delivery log" }).click();
    await expect(page.getByTestId("delivery-log")).toBeVisible();

    // Vehicle 360: rules for one vehicle.
    await page.goto("/vehicles/");
    await page.locator('a[href*="/vehicles/view"]').first().click();
    await page.getByRole("tab", { name: "Alerts", exact: true }).click();
    await expect(page.getByTestId("vehicle-rules")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/vehicle-alerts.png`, fullPage: true });
  });
});
