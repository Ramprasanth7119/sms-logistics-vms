import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { PASSWORD, SHOTS, setAppearance, signIn } from "./helpers";

const API = process.env.E2E_API_URL ?? "http://localhost:4000/api/v1";
const HEADERS = { "x-requested-with": "vms" };

async function token(request: APIRequestContext, email = "admin@demo.smslogistics.in"): Promise<string> {
  const res = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD }, headers: HEADERS });
  return (await res.json()).accessToken;
}

/** A vehicle with its own driver, free for a new trip. */
async function crewedVehicle(request: APIRequestContext) {
  const auth = { ...HEADERS, authorization: `Bearer ${await token(request)}` };
  const vendors = await (await request.get(`${API}/vendors?limit=50`, { headers: auth })).json();
  const mrf = vendors.items.find((v: { code: string }) => v.code === "MRF");
  const n = String(Date.now()).slice(-4);
  const letters = String.fromCharCode(65 + (Date.now() % 26), 65 + ((Date.now() >> 5) % 26));
  const vehicle = await (await request.post(`${API}/vehicles`, { headers: auth, data: { registrationNumber: `TN09${letters}${n}`, vendorId: mrf.id, vehicleType: "hcv" } })).json();
  const driver = await (
    await request.post(`${API}/drivers`, {
      headers: auth,
      data: { vendorId: mrf.id, code: `E2E-${Date.now()}`, name: "E2E Driver", phone: `+9194${String(Date.now()).slice(-8)}`, licenseNumber: `TN09${Date.now()}`, licenseExpiry: "2031-01-01" },
    })
  ).json();
  await request.post(`${API}/vehicles/${vehicle.id}/driver`, { headers: auth, data: { driverId: driver.id } });
  return { vehicle, driver, vendor: mrf };
}

async function choose(page: Page, label: string, text: RegExp | string) {
  const select = page.getByRole("dialog").getByLabel(label);
  const value = await select.locator("option", { hasText: text }).first().getAttribute("value");
  await select.selectOption(value!);
}

test.describe("trips and tracking (Phase 4)", () => {
  test("trip board shows trips under way with progress and delays", async ({ page }) => {
    await signIn(page, "ops@demo.smslogistics.in");
    await page.getByRole("link", { name: "Trips", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Trips" })).toBeVisible();
    await expect(page.getByTestId("trip-row").first()).toBeVisible();
    await expect(page.getByText("In transit").first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/trips-board.png` });
    await page.getByRole("radio", { name: "History" }).click();
    await expect(page.getByTestId("trip-row").first()).toContainText(/Completed|Cancelled|Aborted/);
    await page.getByTestId("trip-row").first().click();
    await expect(page.getByRole("heading", { name: /TRP-\d{4}-\d{6}/ })).toBeVisible();
    await expect(page.getByText("History", { exact: true })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/trip-completed.png`, fullPage: true });
  });

  test("plans a trip and runs it from assignment to completion", async ({ page, request }) => {
    const { vehicle } = await crewedVehicle(request);
    await signIn(page, "ops@demo.smslogistics.in");
    await page.goto("/trips/");
    // The short Create trip form links to the full one for planned routes with coordinates.
    await page.getByRole("button", { name: "Create trip" }).click();
    await page.getByRole("button", { name: /Full form/ }).click();
    const dialog = page.getByRole("dialog");
    await choose(page, "Vendor", "MRF");
    const pickup = dialog.locator("li").nth(0);
    await pickup.getByLabel("Pickup name").fill("Sriperumbudur plant");
    await pickup.getByLabel("Latitude").fill("12.9675");
    await pickup.getByLabel("Longitude").fill("79.942");
    const drop = dialog.locator("li").nth(1);
    await drop.getByLabel("Drop name").fill("Ennore port");
    await drop.getByLabel("Latitude").fill("13.2335");
    await drop.getByLabel("Longitude").fill("80.3255");
    const departure = new Date(Date.now() + 3600_000);
    const local = new Date(departure.getTime() - departure.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    await dialog.getByLabel("Planned departure").fill(local);
    await dialog.getByLabel("Cargo").fill("E2E tyres");
    await choose(page, "Rate", "Per km");
    await dialog.getByLabel("Amount (₹)").fill("45");
    await page.screenshot({ path: `${SHOTS}/trip-form.png` });
    await dialog.getByRole("button", { name: "Create trip" }).click();

    await expect(page.getByRole("heading", { name: /TRP-/ })).toBeVisible();
    await expect(page.getByText("Scheduled").first()).toBeVisible();
    await page.getByRole("button", { name: "Assign vehicle" }).click();
    await choose(page, "Vehicle", vehicle.registrationNumber.replace(/^(..)(..)(..)(....)$/, "$1 $2 $3 $4"));
    await page.getByRole("dialog").getByRole("button", { name: "Assign" }).click();
    await expect(page.getByText("Assigned").first()).toBeVisible();

    await page.getByRole("button", { name: "Dispatch" }).click();
    await expect(page.getByText("Dispatched").first()).toBeVisible();
    await page.getByRole("button", { name: "Start trip" }).click();
    await page.getByRole("dialog").getByLabel("Odometer (km)").fill("1000");
    await page.getByRole("dialog").getByRole("button", { name: "Start trip" }).click();
    await expect(page.getByText("In transit").first()).toBeVisible();
    await page.getByRole("button", { name: "Mark arrived" }).click();
    await expect(page.getByText("Arrived").first()).toBeVisible();
    await page.getByRole("button", { name: "Complete" }).click();
    await page.getByRole("dialog").getByLabel("Odometer (km)").fill("1042.5");
    await page.getByRole("dialog").getByRole("button", { name: "Complete trip" }).click();
    await expect(page.getByText("Completed").first()).toBeVisible();
    await expect(page.getByText("43 km")).toBeVisible(); // 42.5 km by odometer
    for (const step of ["Trip created", "Dispatched", "Left the pickup", "Completed"]) await expect(page.getByText(step, { exact: false }).first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/trip-lifecycle.png`, fullPage: true });
  });

  test("live tracking shows the fleet on the map and a vehicle's details", async ({ page }) => {
    await signIn(page, "ops@demo.smslogistics.in");
    await page.getByRole("link", { name: "Live tracking" }).click();
    await expect(page.getByTestId("live-vehicle").first()).toBeVisible();
    await expect(page.getByTestId("map")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
    await expect(page.getByTestId("stream-state")).toHaveText(/Live|Connecting/);
    // Filter to moving vehicles when the simulator has some on the road.
    await page.getByRole("radio", { name: /Moving/ }).click();
    if ((await page.getByTestId("live-vehicle").count()) === 0) await page.getByRole("radio", { name: /^All/ }).click();
    await page.getByTestId("live-vehicle").first().click();
    await expect(page.getByTestId("vehicle-details")).toBeVisible();
    await expect(page.getByTestId("vehicle-details")).toContainText(/Speed/);
    await page.waitForTimeout(1500); // tiles
    await page.screenshot({ path: `${SHOTS}/live-tracking.png` });
    await setAppearance(page, { accent: "blue" }, "dark");
    await page.reload();
    await expect(page.getByTestId("live-vehicle").first()).toBeVisible();
    await page.waitForTimeout(2000);
    await page.screenshot({ path: `${SHOTS}/live-tracking-dark.png` });
  });

  test("draws a circular geofence on the map", async ({ page }) => {
    await signIn(page, "ops@demo.smslogistics.in");
    await page.goto("/geofences/");
    await page.getByRole("button", { name: "New geofence" }).click();
    const map = page.getByTestId("map");
    await expect(map).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
    const box = (await map.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId("draw-hint")).toContainText("move the centre");
    const name = `E2E yard ${Date.now()}`;
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Create geofence" }).click();
    await expect(page.getByRole("button", { name: new RegExp(`^${name}`) }).first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/geofences.png` });
  });

  test("connects a GPS provider and shows the token once", async ({ page }) => {
    await signIn(page, "admin@demo.smslogistics.in");
    await page.goto("/settings/gps/");
    await expect(page.getByText("Reporting", { exact: true })).toBeVisible();
    await expect(page.getByTestId("gps-account").first()).toBeVisible();
    await page.getByRole("button", { name: "Connect provider" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill(`E2E provider ${Date.now()}`);
    await page.getByRole("dialog").getByRole("button", { name: "Create connection" }).click();
    await expect(page.getByTestId("gps-token")).toHaveText(/^[A-Za-z0-9_-]{43}$/);
    await page.screenshot({ path: `${SHOTS}/gps-connection.png` });
  });
});
