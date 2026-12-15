import { afterEach, describe, expect, it } from "vitest";
import { useSession } from "@/lib/auth/session";
import { localDay, tenantTimeZone } from "./dates";

describe("browser dates use the company's time zone", () => {
  const original = process.env.TZ;
  afterEach(() => {
    process.env.TZ = original;
    useSession.setState({ me: null });
  });

  it("gives India's calendar day on a laptop set to New York", () => {
    process.env.TZ = "America/New_York";
    // 20:00 UTC on 31 October is 01:30 on 1 November in India, and still 31 October in New York.
    const at = new Date("2026-10-31T20:00:00Z");
    expect(tenantTimeZone()).toBe("Asia/Kolkata");
    expect(localDay(at)).toBe("2026-11-01");
  });

  it("follows the signed-in company's own zone", () => {
    useSession.setState({ me: { tenant: { timezone: "Asia/Dubai" } } as never });
    expect(localDay(new Date("2026-10-31T20:00:00Z"))).toBe("2026-11-01");
    expect(localDay(new Date("2026-10-31T19:30:00Z"))).toBe("2026-10-31");
  });

  it("builds finance periods by calendar, not from the laptop clock", async () => {
    process.env.TZ = "Australia/Sydney";
    const { periodRange } = await import("@/components/finance/finance-ui");
    expect(periodRange("last_month", "2026-03-15")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodRange("last_month", "2026-01-05")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(periodRange("this_fy", "2026-03-31")).toEqual({ from: "2025-04-01", to: "2026-03-31" });
    expect(periodRange("this_fy", "2026-04-01")).toEqual({ from: "2026-04-01", to: "2026-04-01" });
    expect(periodRange("last_90", "2026-03-01")).toEqual({ from: "2025-12-02", to: "2026-03-01" });
    expect(periodRange("this_month", "2026-10-31")).toEqual({ from: "2026-10-01", to: "2026-10-31" });
  });
});
