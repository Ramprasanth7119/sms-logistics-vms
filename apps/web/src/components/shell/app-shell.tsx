"use client";

import { Loader2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BrandMark } from "@/components/common/brand";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useSession } from "@/lib/auth/session";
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

  useEffect(() => {
    if (status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    if (status === "authenticated" && me?.mfaSetupRequired && pathname !== "/settings/security") {
      router.replace("/settings/security?setup=mfa");
    }
  }, [status, me?.mfaSetupRequired, pathname, router]);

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
        <main id="main" className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1400px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
