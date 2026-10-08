import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { PASSWORD, SHOTS, signIn } from "./helpers";

const API = process.env.E2E_API_URL ?? "http://localhost:4000/api/v1";
const HEADERS = { "x-requested-with": "vms" };

async function apiToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${API}/auth/login`, { data: { email: "admin@demo.smslogistics.in", password: PASSWORD }, headers: HEADERS });
  expect(res.ok()).toBe(true);
  return (await res.json()).accessToken;
}

async function apiVehicle(request: APIRequestContext, token: string, id: string) {
  const res = await request.get(`${API}/vehicles/${id}`, { headers: { ...HEADERS, authorization: `Bearer ${token}` } });
  return (await res.json()) as { notes: string | null; version: number };
}

/** Sign in, wait until the data is on the device and the service worker controls the page. */
async function prepareOffline(page: Page, vehicleIndex: number): Promise<string> {
  await signIn(page, "admin@demo.smslogistics.in");
  await page.goto("/sync/");
  await expect(page.getByText("Available without a connection.")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.goto("/vehicles/");
  const link = page.locator('a[href*="/vehicles/view"]').nth(vehicleIndex);
  const href = (await link.getAttribute("href"))!;
  await page.goto(href);
  await expect(page.getByText("Specifications")).toBeVisible();
  // Reload once so that the service worker controls the page.
  await page.reload();
  await expect(page.getByText("Specifications")).toBeVisible();
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  return new URL(href, "http://x").searchParams.get("id")!;
}

async function editNotes(page: Page, notes: string): Promise<void> {
  await page.getByRole("button", { name: "Edit" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Notes").fill(notes);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toBeHidden();
}

const indicator = (page: Page) => page.getByTestId("sync-indicator");

test.describe("offline (Phase 3)", () => {
  test.setTimeout(120_000); // first download competes with the other parallel tests
  test("edits offline, survives a reload without network, and syncs once on reconnect", async ({ page, context, request }) => {
    const id = await prepareOffline(page, 2);
    const token = await apiToken(request);
    const before = await apiVehicle(request, token, id);
    const notes = `Offline note ${Date.now()}`;

    await context.setOffline(true);
    await editNotes(page, notes);
    await expect(page.getByText("Saved on this device")).toBeVisible();
    await expect(indicator(page)).toHaveAttribute("data-state", "offline");
    await expect(indicator(page)).toContainText("1 queued");
    await expect(page.getByText(notes)).toBeVisible();

    // The whole app reloads from the service worker and the data from the device.
    await page.reload();
    await expect(page.getByText(notes)).toBeVisible({ timeout: 20_000 });
    await expect(indicator(page)).toContainText("1 queued");
    await page.screenshot({ path: `${SHOTS}/offline-vehicle-360.png` });
    await page.goto("/sync/");
    await expect(page.getByTestId("sync-change")).toHaveCount(1);
    await page.screenshot({ path: `${SHOTS}/sync-center-offline.png`, fullPage: true });

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(indicator(page)).toHaveAttribute("data-state", "synced", { timeout: 30_000 });
    await expect(page.getByText("Everything is synced")).toBeVisible();

    const after = await apiVehicle(request, token, id);
    expect(after.notes).toBe(notes);
    expect(after.version).toBe(before.version + 1); // applied exactly once
  });

  test("shows a conflict and lets the user keep their change", async ({ page, context, request }) => {
    const id = await prepareOffline(page, 3);
    const token = await apiToken(request);
    const mine = `Mine ${Date.now()}`;

    await context.setOffline(true);
    await editNotes(page, mine);
    await expect(indicator(page)).toContainText("1 queued");

    // Meanwhile someone else edits the same vehicle.
    const current = await apiVehicle(request, token, id);
    const theirs = `Theirs ${Date.now()}`;
    const patched = await request.patch(`${API}/vehicles/${id}`, {
      headers: { ...HEADERS, authorization: `Bearer ${token}` },
      data: { notes: theirs, version: current.version },
    });
    expect(patched.ok()).toBe(true);

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(indicator(page)).toHaveAttribute("data-state", "attention", { timeout: 30_000 });

    await indicator(page).click();
    const change = page.getByTestId("sync-change");
    await expect(change).toHaveAttribute("data-status", "conflict");
    await expect(change.getByRole("cell", { name: mine })).toBeVisible();
    await expect(change.getByRole("cell", { name: theirs })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/sync-center-conflict.png`, fullPage: true });

    await change.getByRole("button", { name: "Keep my change" }).click();
    await expect(page.getByText("Everything is synced")).toBeVisible({ timeout: 30_000 });
    expect((await apiVehicle(request, token, id)).notes).toBe(mine);
  });
});
