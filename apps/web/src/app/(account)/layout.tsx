"use client";

import { Loader2, LogOut } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { BrandMark } from "@/components/common/brand";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth/session";

/**
 * The payee's own pages (drivers): a plain header and one column, no admin navigation. Office
 * users reach the same page as a read-only preview of a driver (/account?driver=…).
 */
export default function AccountLayout({ children }: { children: React.ReactNode }) {
  const status = useSession((s) => s.status);
  const me = useSession((s) => s.me);
  const signOut = useSession((s) => s.signOut);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [status, pathname, router]);

  if (status !== "authenticated" || !me) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  }
  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-2xl items-center justify-between gap-3 px-4">
          <BrandMark hideLabel className="shrink-0" />
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{me.user.name}</p>
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              await signOut();
              router.replace("/login");
            }}
          >
            <LogOut aria-hidden /> Sign out
          </Button>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-2xl px-4 pt-4 pb-16">
        {children}
      </main>
    </div>
  );
}
