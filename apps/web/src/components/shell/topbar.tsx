"use client";

import type { AuthTokensResponse } from "@vms/contracts";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Building2, Check, ChevronDown, LogOut, Menu, Monitor, Moon, Palette, RefreshCw, ShieldCheck, Sun } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, errorMessage } from "@/lib/api/client";
import { ACCENTS, setAppearance, useAppearance } from "@/lib/appearance";
import { useSession } from "@/lib/auth/session";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSyncStatus } from "@/lib/offline/engine";
import { NotificationBell } from "@/components/alerts/alert-ui";
import { GlobalSearch } from "./global-search";
import { SyncIndicator } from "./sync-indicator";
import { titleFor } from "./nav";

function RefreshButton() {
  const qc = useQueryClient();
  const fetching = useIsFetching();
  return (
    <Button variant="ghost" size="icon" className="size-9" aria-label="Refresh data" title="Refresh data" onClick={() => void qc.invalidateQueries()}>
      <RefreshCw className={cn("size-[18px]", fetching > 0 && "animate-spin")} aria-hidden />
    </Button>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

function TenantSwitcher() {
  const me = useSession((s) => s.me);
  const accept = useSession((s) => s.accept);
  const router = useRouter();
  if (!me?.tenant) return null;
  const single = me.tenants.length <= 1;
  const label = (
    <>
      <Building2 className="size-4 text-muted-foreground" aria-hidden />
      <span className="max-w-[180px] truncate">{me.tenant.name}</span>
      {!single && <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />}
    </>
  );
  if (single) return <span className="hidden items-center gap-2 text-sm font-medium md:inline-flex">{label}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" className="hidden h-9 gap-2 md:inline-flex" />}>{label}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Switch organization</DropdownMenuLabel>
          {me.tenants.map((t) => (
            <DropdownMenuItem
              key={t.id}
              onClick={async () => {
                if (t.id === me.tenant?.id) return;
                try {
                  accept(await api<AuthTokensResponse>("/auth/switch-tenant", { method: "POST", body: { tenantId: t.id } }));
                  router.replace("/dashboard");
                  toast.success(`Switched to ${t.name}`);
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              <span className="grid flex-1">
                <span className="font-medium">{t.name}</span>
                <span className="text-xs text-muted-foreground">{t.roleName}</span>
              </span>
              {t.id === me.tenant?.id && <Check className="size-4 text-primary" aria-label="Current" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ThemeMenu() {
  const { theme, setTheme } = useTheme();
  const appearance = useAppearance();
  const router = useRouter();
  const modes = [
    { key: "light", label: "Light", icon: Sun },
    { key: "dark", label: "Dark", icon: Moon },
    { key: "system", label: "System", icon: Monitor },
  ] as const;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="size-9" aria-label="Theme and colours" />}>
        <Sun className="size-[18px] dark:hidden" aria-hidden />
        <Moon className="hidden size-[18px] dark:block" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Mode</DropdownMenuLabel>
          <div className="grid grid-cols-3 gap-1 px-1 pb-1">
            {modes.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => setTheme(key)}
                aria-pressed={theme === key}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-md border border-transparent py-2 text-xs text-muted-foreground hover:bg-muted",
                  theme === key && "border-primary/40 bg-brand-soft text-primary",
                )}
              >
                <Icon className="size-4" aria-hidden />
                {label}
              </button>
            ))}
          </div>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Accent</DropdownMenuLabel>
          <div className="grid grid-cols-8 gap-1.5 px-2 pb-2">
            {ACCENTS.map((a) => (
              <button
                key={a.key}
                type="button"
                title={a.label}
                aria-label={`${a.label} accent`}
                aria-pressed={appearance.accent === a.key}
                onClick={() => setAppearance({ accent: a.key })}
                className={cn(
                  "grid size-6 place-items-center rounded-full ring-offset-2 ring-offset-popover transition-transform hover:scale-110",
                  appearance.accent === a.key && "ring-2 ring-foreground/70",
                )}
                style={{ background: a.swatch }}
              >
                {appearance.accent === a.key && <Check className="size-3.5 text-white" aria-hidden />}
              </button>
            ))}
          </div>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => router.push("/settings/appearance")}>
          <Palette aria-hidden /> All appearance settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const me = useSession((s) => s.me);
  const signOut = useSession((s) => s.signOut);
  const unsynced = useSyncStatus((s) => s.pending + s.attention);
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  if (!me) return null;
  const leave = async () => {
    await signOut();
    router.replace("/login");
  };
  return (
    <>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Sign out with unsynced changes?</DialogTitle>
            <DialogDescription>
              {unsynced} change{unsynced === 1 ? " has" : "s have"} not reached the server yet. Signing out removes all data from this device, including these changes.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => router.push("/sync")}>
              Open Sync Center
            </Button>
            <Button variant="destructive" onClick={() => void leave()}>
              Sign out and discard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DropdownMenu>
        <DropdownMenuTrigger render={<button type="button" className="flex items-center gap-2 rounded-full p-0.5 pr-2 hover:bg-muted" aria-label="Account menu" />}>
          <span className="vms-glow-ring grid size-8 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
            {initials(me.user.name)}
          </span>
          <span className="hidden text-left leading-tight sm:block">
            <span className="block max-w-[140px] truncate text-sm font-medium">{me.user.name}</span>
            <span className="block max-w-[140px] truncate text-[0.7rem] text-muted-foreground">
              {me.membership?.roleName ?? (me.user.isPlatformAdmin ? "Platform admin" : "")}
            </span>
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="grid">
              <span className="truncate font-medium text-foreground">{me.user.name}</span>
              <span className="truncate text-xs font-normal">{me.user.email ?? me.user.phone}</span>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => router.push("/settings/security")}>
            <ShieldCheck aria-hidden /> Security
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => router.push("/settings/appearance")}>
            <Palette aria-hidden /> Appearance
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => (unsynced > 0 ? setConfirming(true) : void leave())}
          >
            <LogOut aria-hidden /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

export function Topbar({ onOpenMenu }: { onOpenMenu: () => void }) {
  const pathname = usePathname();
  return (
    <header className="vms-topbar sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-border bg-background/80 px-3 backdrop-blur-md sm:gap-3 sm:px-6">
      <Button variant="ghost" size="icon" className="size-9 lg:hidden" onClick={onOpenMenu} aria-label="Open navigation">
        <Menu className="size-5" />
      </Button>
      <p className="min-w-0 truncate text-[0.95rem] font-semibold tracking-tight lg:hidden">{titleFor(pathname)}</p>
      <TenantSwitcher />
      <div className="mx-auto flex justify-end px-1 md:w-full md:max-w-md md:justify-center md:px-2">
        <GlobalSearch />
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        <SyncIndicator />
        <NotificationBell />
        {/* Phones: refresh is pull-to-refresh / automatic, theme lives in the user menu. */}
        <span className="hidden sm:contents">
          <RefreshButton />
          <ThemeMenu />
        </span>
        <UserMenu />
      </div>
    </header>
  );
}
