"use client";

import type { AuthTokensResponse } from "@vms/contracts";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Building2, Check, ChevronDown, LogOut, Maximize, Menu, Minimize, Monitor, Moon, Palette, RefreshCw, ShieldCheck, Sun } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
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
import { useSession } from "@/lib/auth/session";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSyncStatus } from "@/lib/offline/engine";
import { NotificationBell } from "@/components/alerts/alert-ui";
import { GlobalSearch } from "./global-search";
import { SyncIndicator } from "./sync-indicator";
import { isDeskRole, titleFor } from "./nav";
import { type ScreenSize, setAppearance, useAppearance } from "@/lib/appearance";

function RefreshButton() {
  const qc = useQueryClient();
  const fetching = useIsFetching();
  return (
    <Button variant="secondary" size="icon" className="rounded-full border border-[var(--line-strong)]" aria-label="Refresh data" title="Refresh data" onClick={() => void qc.invalidateQueries()}>
      <RefreshCw className={cn("size-5", fetching > 0 && "animate-spin")} aria-hidden />
    </Button>
  );
}

/** Full screen for an office TV or LED screen: hides the browser bars. Esc also leaves it. */
function FullscreenButton() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => toast.error("This browser blocked full screen."));
  };
  const label = on ? "Leave full screen" : "Full screen (for a TV or LED screen)";
  return (
    <Button variant="secondary" size="icon" className="hidden rounded-full border border-[var(--line-strong)] lg:inline-flex" aria-label={label} title={label} onClick={toggle}>
      {on ? <Minimize className="size-5" aria-hidden /> : <Maximize className="size-5" aria-hidden />}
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
  const unsynced = useSyncStatus((s) => s.pending + s.attention);
  const router = useRouter();
  const [confirming, setConfirming] = useState<{ id: string; name: string } | null>(null);
  if (!me?.tenant) return null;
  const switchTo = async (t: { id: string; name: string }) => {
    setConfirming(null);
    try {
      accept(await api<AuthTokensResponse>("/auth/switch-tenant", { method: "POST", body: { tenantId: t.id } }));
      router.replace("/dashboard");
      toast.success(`Switched to ${t.name}`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const single = me.tenants.length <= 1;
  const label = (
    <>
      <Building2 className="size-4 text-ink-3" aria-hidden />
      <span className="max-w-[11.25rem] truncate">{me.tenant.name}</span>
      {!single && <ChevronDown className="size-4 text-ink-3" aria-hidden />}
    </>
  );
  if (single) return <span className="hidden h-10 items-center gap-2 rounded-full bg-surface-warm px-4 text-sm font-medium md:inline-flex">{label}</span>;
  return (
    <>
    <Dialog open={!!confirming} onOpenChange={(o) => !o && setConfirming(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Switch with unsynced changes?</DialogTitle>
          <DialogDescription>
            {unsynced} change{unsynced === 1 ? " has" : "s have"} not reached the server yet. They stay on this device and are sent when you come back to {me.tenant.name}.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => router.push("/sync")}>
            Open Sync Center
          </Button>
          <Button onClick={() => confirming && void switchTo(confirming)}>Switch to {confirming?.name}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="secondary" className="hidden md:inline-flex" />}>{label}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Switch organization</DropdownMenuLabel>
          {me.tenants.map((t) => (
            <DropdownMenuItem
              key={t.id}
              onClick={() => {
                if (t.id === me.tenant?.id) return;
                if (unsynced > 0) setConfirming(t);
                else void switchTo(t);
              }}
            >
              <span className="grid flex-1">
                <span className="font-medium">{t.name}</span>
                <span className="text-xs text-muted-foreground">{t.roleName}</span>
              </span>
              {t.id === me.tenant?.id && <Check className="size-4 text-foreground" aria-label="Current" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    </>
  );
}

function ThemeMenu() {
  const { theme, setTheme } = useTheme();
  const router = useRouter();
  const modes = [
    { key: "light", label: "Light", icon: Sun },
    { key: "dark", label: "Dark", icon: Moon },
    { key: "system", label: "System", icon: Monitor },
  ] as const;
  const appearance = useAppearance();
  const sizes: { key: ScreenSize; label: string; cls: string }[] = [
    { key: "auto", label: "Auto", cls: "text-sm" },
    { key: "normal", label: "Normal", cls: "text-xs" },
    { key: "large", label: "Large", cls: "text-base" },
    { key: "xlarge", label: "XL", cls: "text-lg" },
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="secondary" size="icon" className="rounded-full border border-[var(--line-strong)]" aria-label="Theme" />}>
        <Sun className="size-5 dark:hidden" aria-hidden />
        <Moon className="hidden size-5 dark:block" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <div className="grid grid-cols-3 gap-1 px-1 pb-1">
            {modes.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => setTheme(key)}
                aria-pressed={theme === key}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl py-2.5 text-xs text-ink-3 hover:bg-surface-inset hover:text-foreground",
                  theme === key && "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground",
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
          <DropdownMenuLabel>Screen size</DropdownMenuLabel>
          <div className="grid grid-cols-4 gap-1 px-1 pb-1">
            {sizes.map(({ key, label, cls }) => (
              <button
                key={key}
                type="button"
                onClick={() => setAppearance({ screen: key })}
                aria-pressed={appearance.screen === key}
                aria-label={`Screen size ${label}`}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl py-2 text-xs text-ink-3 hover:bg-surface-inset hover:text-foreground",
                  appearance.screen === key && "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground",
                )}
              >
                <span className={cn("leading-none font-semibold", cls)} aria-hidden>Aa</span>
                {label}
              </button>
            ))}
          </div>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => router.push("/settings/appearance")}>
          <Palette aria-hidden /> Appearance settings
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
        <DropdownMenuTrigger render={<button type="button" className="flex items-center gap-2.5 rounded-full p-1 pr-1 hover:bg-surface-warm xl:pr-3" aria-label="Account menu" />}>
          <span className="grid size-10 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
            {initials(me.user.name)}
          </span>
          <span className="hidden text-left leading-tight xl:block">
            <span className="block max-w-[8.75rem] truncate text-sm font-medium">{me.user.name}</span>
            <span className="block max-w-[8.75rem] truncate text-xs text-ink-3">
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
  const desk = useSession((s) => isDeskRole(s.me?.membership?.roleKey));
  // A line under the bar only once the page has scrolled under it.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <header data-scrolled={scrolled} className="vms-topbar sticky top-0 z-20 flex h-16 items-center gap-2 px-3 sm:gap-3 sm:px-5 lg:px-6">
      <Button variant="secondary" size="icon" className="lg:hidden" onClick={onOpenMenu} aria-label="Open navigation">
        <Menu className="size-5" />
      </Button>
      <p className="min-w-0 flex-1 truncate text-base font-semibold tracking-[-0.01em] sm:text-xl lg:hidden">{titleFor(pathname)}</p>
      <TenantSwitcher />
      <div className="flex min-w-0 justify-end px-0 sm:mx-auto sm:px-1 lg:w-full lg:max-w-md lg:justify-center lg:px-2">
        {!desk && <GlobalSearch />}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {/* A Trip Desk is online only and has no search, sync or alerts. */}
        {!desk && <SyncIndicator />}
        {!desk && <NotificationBell />}
        {/* Phones: refresh is pull-to-refresh / automatic, theme lives in the user menu. */}
        <span className="hidden sm:contents">
          <RefreshButton />
          <FullscreenButton />
          <ThemeMenu />
        </span>
        <UserMenu />
      </div>
    </header>
  );
}
