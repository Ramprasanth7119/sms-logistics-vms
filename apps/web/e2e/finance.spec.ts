import { type APIRequestContext, expect, test } from "@playwright/test";
import { PASSWORD, SHOTS, signIn } from "./helpers";

const API = process.env.E2E_API_URL ?? "http://localhost:4000/api/v1";
const HEADERS = { "x-requested-with": "vms" };

/** Each run bills trips; cancel one unpaid invoice first so there are always trips to bill. */
async function freeSomeTrips(request: APIRequestContext) {
  const login = await request.post(`${API}/auth/login`, { data: { email: "finance@demo.smslogistics.in", password: PASSWORD }, headers: HEADERS });
  const auth = { ...HEADERS, authorization: `Bearer ${(await login.json()).accessToken}` };
  const list = await (await request.get(`${API}/finance/invoices?status=issued&limit=100`, { headers: auth })).json();
  const unpaid = (list.items as { id: string; paid: string; version: number }[]).find((i) => Number(i.paid) === 0);
  if (unpaid) await request.post(`${API}/finance/invoices/${unpaid.id}/cancel`, { data: { reason: "E2E: re-bill these trips", version: unpaid.version }, headers: auth });
}

test.describe("finance (Phase 6)", () => {
  test("P&L, entry approval and posting, GST invoice and payment", async ({ page, request }) => {
    test.setTimeout(120_000);
    await freeSomeTrips(request);
    await signIn(page, "finance@demo.smslogistics.in");
    await page.getByRole("link", { name: "Expenses & income" }).click();
    await expect(page.getByTestId("pnl-table").locator("tbody tr").first()).toBeVisible();
    await page.getByRole("radio", { name: "Vehicle" }).click();
    await expect(page.getByTestId("pnl-table").getByText("Shared")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/finance-pnl.png`, fullPage: true });

    // A new expense, sent for approval, then approved and posted.
    await page.getByRole("button", { name: "Add entry" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Category").selectOption({ label: "Parking" });
    await dialog.getByLabel("Vendor").selectOption({ index: 1 });
    await dialog.getByLabel("Amount (₹, before tax)").fill("640");
    await dialog.getByLabel("Reference").fill("E2E-PARK");
    await dialog.getByRole("button", { name: "Submit for approval" }).click();
    await expect(page.getByText("Sent for approval")).toBeVisible();
    await page.getByRole("tab", { name: /Entries/ }).click();
    const row = page.getByTestId("finance-entries").locator("li", { hasText: "E2E-PARK" }).first();
    await row.getByRole("button", { name: "Approve & post" }).click();
    await expect(page.getByText("Posted to the books")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/finance-entries.png` });

    // Bill a customer's unbilled trips.
    await page.getByRole("link", { name: "Billing & payments" }).click();
    await expect(page.getByTestId("invoices")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/billing-invoices.png` });
    await page.getByRole("button", { name: "New invoice" }).click();
    const inv = page.getByRole("dialog");
    const customer = inv.getByLabel("Customer");
    await expect(customer.locator("option").nth(1)).toBeAttached();
    const count = await customer.locator("option").count();
    for (let i = 1; i < count; i++) {
      await customer.selectOption({ index: i });
      const ready = inv.getByRole("button", { name: /^Select (all|oldest)/ }).or(inv.getByText("Every completed trip of this customer is billed."));
      await expect(ready).toBeVisible();
      if (await inv.getByRole("button", { name: /^Select (all|oldest)/ }).isVisible()) break;
    }
    await inv.getByRole("button", { name: /^Select (all|oldest)/ }).click();
    await inv.getByRole("button", { name: "Create draft" }).click();
    const doc = page.getByTestId("tax-invoice");
    await expect(doc.getByText("DRAFT INVOICE")).toBeVisible();
    await page.getByRole("button", { name: "Issue invoice" }).click();
    await expect(doc.getByText("TAX INVOICE")).toBeVisible();
    await expect(doc.getByText(/INV\/\d{4}-\d{2}\/\d{5}/)).toBeVisible();
    await expect(doc.getByText(/Rupees.*Only/)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/billing-tax-invoice.png`, fullPage: true });

    await page.goto("/billing/?tab=gst");
    await expect(page.getByTestId("gst-summary")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/billing-gst.png`, fullPage: true });
  });
});
