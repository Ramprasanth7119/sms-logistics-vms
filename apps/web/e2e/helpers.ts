import { expect, type Page } from "@playwright/test";

export const PASSWORD = process.env.SEED_PASSWORD ?? "Vms@Demo2026!";
export const SHOTS = "test-results/screens";

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto("/login/");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Generous: the full suite signs in from six browsers at once.
  await expect(page).toHaveURL(/\/dashboard\/?$/, { timeout: 30_000 });
}

export async function setAppearance(page: Page, appearance: Record<string, string>, mode?: "light" | "dark"): Promise<void> {
  await page.evaluate(
    ({ appearance, mode }) => {
      localStorage.setItem("vms.appearance", JSON.stringify(appearance));
      if (mode) localStorage.setItem("theme", mode);
    },
    { appearance, mode },
  );
}
