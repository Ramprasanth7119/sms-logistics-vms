"use client";

import { LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { BrandMark } from "@/components/common/brand";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth/session";

/** The whole app for a client login: a brand bar and the one page. No menu, search, alerts or offline sync. */
export function ClientShell({ children }: { children: React.ReactNode }) {
  const me = useSession((s) => s.me);
  const signOut = useSession((s) => s.signOut);
  const router = useRouter();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-[4.5rem] items-center justify-between gap-3 px-4 sm:px-6">
        <BrandMark variant="sidebar" />
        <div className="flex items-center gap-3">
          <span className="hidden max-w-[13.75rem] truncate text-sm text-ink-3 sm:inline">{me?.user.name}</span>
          <Button
            variant="secondary"
            onClick={async () => {
              await signOut();
              router.replace("/login");
            }}
          >
            <LogOut aria-hidden /> Sign out
          </Button>
        </div>
      </header>
      <main id="main" className="min-w-0 flex-1 px-4 pt-2 pb-10 sm:px-6">
        <div className="mx-auto w-full max-w-[75rem]">{children}</div>
      </main>
    </div>
  );
}
