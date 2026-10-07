"use client";

import { Bell, Moon, Sun, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useTheme } from "next-themes";
import { useState, useEffect } from "react";
import { GlobalSearch } from "./global-search";

interface TopBarProps {
  title: string;
  subtitle?: string;
}

export function TopBar({ title, subtitle }: TopBarProps) {
  const { theme, setTheme } = useTheme();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const handleRefresh = () => {
    setIsRefreshing(true);
    setTimeout(() => setIsRefreshing(false), 1000);
  };

  return (
    <header className="h-16 flex items-center justify-between px-6 shrink-0 app-topbar">
      <div className="min-w-0 mr-4">
        <h1 className="text-base font-semibold truncate app-text">{title}</h1>
        {subtitle && <p className="text-xs truncate app-text-faint">{subtitle}</p>}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {/* Global search */}
        <GlobalSearch />

        <Button
          variant="ghost" size="icon"
          onClick={handleRefresh}
          className="app-text-muted hover:app-text w-9 h-9"
        >
          <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`} />
        </Button>

        {mounted && (
          <Button
            variant="ghost" size="icon"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="app-text-muted hover:app-text w-9 h-9"
          >
            {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </Button>
        )}

        <Button variant="ghost" size="icon" className="relative w-9 h-9 app-text-muted">
          <Bell className="w-4 h-4" />
          <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-red-500 text-[9px] font-bold text-white flex items-center justify-center">
            6
          </span>
        </Button>

        <div className="w-px h-5 mx-1" style={{ backgroundColor: "var(--app-border)" }} />

        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-500 to-cyan-500 flex items-center justify-center shadow">
          <span className="text-[11px] font-bold text-white">SA</span>
        </div>
      </div>
    </header>
  );
}
