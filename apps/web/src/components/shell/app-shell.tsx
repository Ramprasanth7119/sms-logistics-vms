"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BrandMark } from "@/components/common/brand";
import { PointerHalo } from "./pointer-halo";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useSession } from "@/lib/auth/session";
import { canSeeMilk, isMilkDesk, isMilkPath } from "@/lib/milk/access";
import { startSync } from "@/lib/offline/engine";
import { CLIENT_HOME, deskHome, deskMayOpen, isClientRole, isDeskRole, isFinanceRole } from "./nav";
import { ClientShell } from "./client-shell";
import { BottomNav } from "./bottom-nav";
import { Sidebar, SidebarNav } from "./sidebar";
import { Topbar } from "./topbar";

const COLLAPSE_KEY = "vms.sidebar.collapsed";

/** Authenticated layout: redirects to sign-in when there is no session, and to MFA setup when required. */
export function AppShell({ children }: { children: React.ReactNode }) {
  const status = useSession((s) => s.status);
  const me = useSession((s) => s.me);
  const router = useRouter();
  const pathname = usePathname();
  // The shell renders only after the session loads on the client, so reading storage here is safe.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(COLLAPSE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const queryClient = useQueryClient();

  // Offline copy and sync for the signed-in user and organization (stopped on sign-out).
  const client = isClientRole(me?.membership?.roleKey);
  const desk = isDeskRole(me?.membership?.roleKey);
  const syncKey = status === "authenticated" && me?.tenant && !me.mfaSetupRequired && !client && !desk ? `${me.tenant.id}:${me.user.id}` : null;
  useEffect(() => {
    if (syncKey && me) void startSync(me, queryClient);
    // me is read when the key changes; other profile updates do not restart sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey, queryClient]);

  useEffect(() => {
    // The whole address, so a deep link (e.g. /trips/view?id=…) survives the sign-in.
    if (status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname + window.location.search)}`);
    if (status === "authenticated" && me?.mfaSetupRequired && pathname !== "/settings/security") {
      router.replace("/settings/security?setup=mfa");
    }
    // Drivers land on their own account (advances and balance) instead of the office dashboard.
    if (status === "authenticated" && me?.membership?.scopeType === "self" && pathname === "/dashboard") router.replace("/account");
    // A client login sees one page only: anything else goes back to it.
    if (status === "authenticated" && isClientRole(me?.membership?.roleKey) && pathname !== CLIENT_HOME) router.replace(CLIENT_HOME);
    // A Trip Desk login works on its trips only (a Milk desk also on the Milk pages): anything else goes back home.
    if (status === "authenticated" && isDeskRole(me?.membership?.roleKey) && !deskMayOpen(pathname, canSeeMilk(me))) router.replace(deskHome(isMilkDesk(me)));
    // The Milk pages are for the admin and the Milk desk: other logins are sent to their own home.
    if (status === "authenticated" && isMilkPath(pathname) && !isDeskRole(me?.membership?.roleKey) && !canSeeMilk(me)) router.replace("/dashboard");
    // The finance team lands on the finance dashboard.
    if (status === "authenticated" && isFinanceRole(me?.membership?.roleKey) && pathname === "/dashboard") router.replace("/finance-dashboard");
  }, [status, me, pathname, router]);

  if (status !== "authenticated") {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  }

  if (client) return <ClientShell>{pathname === CLIENT_HOME ? children : null}</ClientShell>;

  return (
    <div className="flex min-h-dvh">
      <PointerHalo />
      <Sidebar
        collapsed={collapsed}
        onToggle={() => {
          setCollapsed((c) => {
            try {
              window.localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
            } catch {
              // ignore
            }
            return !c;
          });
        }}
      />
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="vms-sidebar w-[18rem] gap-0 rounded-r-2xl border-0 p-0" showCloseButton={false}>
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <div className="flex h-16 items-center px-5">
            <BrandMark variant="sidebar" />
          </div>
          <div className="overflow-y-auto px-3 pb-6">
            <SidebarNav rail="sheet" onNavigate={() => setMobileOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>
      <div className="vms-workspace flex min-w-0 flex-1 flex-col">
        <Topbar onOpenMenu={() => setMobileOpen(true)} />
        {/* Bottom padding on phones keeps the last row clear of the tab bar. */}
        <main id="main" className="min-w-0 flex-1 px-4 pt-4 pb-28 sm:px-5 sm:pt-5 lg:px-6 lg:pt-6 lg:pb-8">
          {/* Wide screens get the room: the cap only stops lines growing unreadably long. */}
          <div className="mx-auto w-full max-w-[120rem]">{children}</div>
        </main>
      </div>
      <BottomNav onOpenMenu={() => setMobileOpen(true)} />
    </div>
  );
}
