import { deskMayOpen, MILK_ADMIN, MILK_ANALYSIS, MILK_SECTION } from "@/components/shell/nav";
import { isMilkMoneyPath } from "@/lib/milk/access";

/** The logins the Role preview compares, in the words the office uses. */
export const PREVIEW_ROLES = [
  { id: "admin", label: "Admin", detail: "The Tenant Admin login" },
  { id: "milk_desk", label: "Milk desk", detail: "A Trip Desk login with the Milk client ticked" },
  { id: "other_desk", label: "MRF or Apollo desk", detail: "A Trip Desk login without Milk" },
  { id: "others", label: "Other logins", detail: "Finance, operations, fleet, vendor, driver and client logins" },
] as const;
export type PreviewRole = (typeof PREVIEW_ROLES)[number]["id"];

/**
 * Which Milk pages each login may open, worked out with the same rules the menu and the address
 * guard use (nav.ts deskMayOpen, access.ts), so the preview cannot drift from what really happens.
 */
export function milkPageAccess(): { label: string; href: string; adminOnly: boolean; open: Record<PreviewRole, boolean> }[] {
  return [...MILK_ADMIN.items, ...MILK_SECTION.items, ...MILK_ANALYSIS.items].map((item) => ({
    label: item.label,
    href: item.href,
    adminOnly: isMilkMoneyPath(item.href),
    open: {
      // canSeeMilk: the Tenant Admin sees every Milk page.
      admin: true,
      milk_desk: deskMayOpen(item.href, true),
      other_desk: deskMayOpen(item.href, false),
      // canSeeMilk: no other login sees the Milk section.
      others: false,
    },
  }));
}
