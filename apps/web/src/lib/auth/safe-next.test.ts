import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

const O = "https://vms.example.in";
const go = (next: string | null) => safeNext(next, "/dashboard", O);

describe("safeNext", () => {
  it("keeps a page of this app with its query and hash", () => {
    expect(go("/trips/view?id=1")).toBe("/trips/view?id=1");
    expect(go("/vehicles/view?id=2&tab=trips#docs")).toBe("/vehicles/view?id=2&tab=trips#docs");
  });

  it.each([
    ["/\\evil.com"],
    ["/\t/evil.com"],
    ["/\n/evil.com"],
    ["//evil.com"],
    ["https://evil.com"],
    ["HTTPS://evil.com"],
    ["/%5Cevil.com"],
    ["/%5cevil.com"],
    ["/%2F/evil.com"],
    ["/%09/evil.com"],
    ["javascript:alert(1)"],
    ["/%E0%A4%A"],
    [""],
    [null],
  ])("refuses %j", (next) => {
    expect(go(next)).toBe("/dashboard");
  });

  it("never sends a signed-in user back to a sign-in page", () => {
    expect(go("/finance-login")).toBe("/dashboard");
    expect(go("/login?next=/trips")).toBe("/dashboard");
  });
});
