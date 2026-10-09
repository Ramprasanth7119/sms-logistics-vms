"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BrandMark } from "@/components/common/brand";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useSession } from "@/lib/auth/session";
import { startSync } from "@/lib/offline/engine";
import { isFinanceRole } from "./nav";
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
  const syncKey = status === "authenticated" && me?.tenant && !me.mfaSetupRequired ? `${me.tenant.id}:${me.user.id}` : null;
  useEffect(() => {
    if (syncKey && me) void startSync(me, queryClient);
    // me is read when the key changes; other profile updates do not restart sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey, queryClient]);

  useEffect(() => {
    if (status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    if (status === "authenticated" && me?.mfaSetupRequired && pathname !== "/settings/security") {
      router.replace("/settings/security?setup=mfa");
    }
    // Drivers land on their own account (advances and balance) instead of the office dashboard.
    if (status === "authenticated" && me?.membership?.scopeType === "self" && pathname === "/dashboard") router.replace("/account");
    // The finance team lands on the finance dashboard.
    if (status === "authenticated" && isFinanceRole(me?.membership?.roleKey) && pathname === "/dashboard") router.replace("/finance-dashboard");
  }, [status, me?.mfaSetupRequired, me?.membership?.scopeType, me?.membership?.roleKey, pathname, router]);

  if (status !== "authenticated") {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh">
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
        <SheetContent side="left" className="vms-sidebar w-[280px] border-0 p-0" showCloseButton={false}>
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <div className="flex h-16 items-center px-4">
            <BrandMark variant="sidebar" />
          </div>
          <div className="overflow-y-auto px-3 pb-6">
            <SidebarNav onNavigate={() => setMobileOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>
      <div className="vms-workspace flex min-w-0 flex-1 flex-col">
        <Topbar onOpenMenu={() => setMobileOpen(true)} />
        {/* Bottom padding on phones keeps the last row clear of the tab bar. */}
        <main id="main" className="min-w-0 flex-1 px-3 pt-4 pb-24 sm:px-5 lg:px-6 lg:pb-4">
          {/* Wide screens get the room: the cap only stops lines growing unreadably long. */}
          <div className="mx-auto w-full max-w-[1920px]">{children}</div>
        </main>
      </div>
      <BottomNav onOpenMenu={() => setMobileOpen(true)} />
    </div>
  );
}
