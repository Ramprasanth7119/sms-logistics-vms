"use client";

import { LucideIcon, TrendingUp, TrendingDown } from "lucide-react";
import { cn } from "@/lib/utils";

type Color = "blue"|"violet"|"emerald"|"amber"|"orange"|"cyan"|"green"|"red";

const gradMap: Record<Color, string> = {
  blue:    "from-blue-500/20 to-blue-600/5 border-blue-500/25",
  violet:  "from-violet-500/20 to-violet-600/5 border-violet-500/25",
  emerald: "from-emerald-500/20 to-emerald-600/5 border-emerald-500/25",
  amber:   "from-amber-500/20 to-amber-600/5 border-amber-500/25",
  orange:  "from-orange-500/20 to-orange-600/5 border-orange-500/25",
  cyan:    "from-cyan-500/20 to-cyan-600/5 border-cyan-500/25",
  green:   "from-green-500/20 to-green-600/5 border-green-500/25",
  red:     "from-red-500/20 to-red-600/5 border-red-500/25",
};
const iconMap: Record<Color, string> = {
  blue:    "bg-blue-500/20 text-blue-500",
  violet:  "bg-violet-500/20 text-violet-500",
  emerald: "bg-emerald-500/20 text-emerald-500",
  amber:   "bg-amber-500/20 text-amber-500",
  orange:  "bg-orange-500/20 text-orange-500",
  cyan:    "bg-cyan-500/20 text-cyan-500",
  green:   "bg-green-500/20 text-green-500",
  red:     "bg-red-500/20 text-red-500",
};
const textMap: Record<Color, string> = {
  blue: "text-blue-500", violet: "text-violet-500", emerald: "text-emerald-500",
  amber: "text-amber-500", orange: "text-orange-500", cyan: "text-cyan-500",
  green: "text-green-500", red: "text-red-500",
};

interface KPICardProps {
  title: string; value: string; sub: string;
  icon: LucideIcon; trend: string; trendUp: boolean;
  color: Color; detail: string;
}

export function KPICard({ title, value, sub, icon: Icon, trend, trendUp, color, detail }: KPICardProps) {
  return (
    <div className={cn(
      "relative rounded-xl border bg-gradient-to-br p-4 overflow-hidden transition-all hover:scale-[1.01]",
      gradMap[color]
    )}>
      <div className="flex items-start justify-between mb-3">
        <div className={cn("w-9 h-9 rounded-lg flex items-center justify-center shrink-0", iconMap[color])}>
          <Icon className="w-4 h-4" />
        </div>
        <div className={cn(
          "flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full",
          trendUp ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-red-500/15 text-red-600 dark:text-red-400"
        )}>
          {trendUp ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
          {trend}
        </div>
      </div>
      <p className="text-2xl font-bold app-text mb-0.5">{value}</p>
      <p className="text-xs app-text-muted">{sub}</p>
      <p className="text-xs app-text-faint mt-2 border-t border-black/5 dark:border-white/5 pt-2">{detail}</p>
      <div className="absolute -right-4 -bottom-4 w-20 h-20 rounded-full bg-white/5 dark:bg-white/3 blur-xl pointer-events-none" />
    </div>
  );
}
