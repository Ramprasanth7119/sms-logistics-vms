import { ShieldCheck, Truck, WifiOff } from "lucide-react";
import { RouteField } from "@/components/auth/route-field";
import { BrandMark } from "@/components/common/brand";
import "@/styles/auth-legacy.css";

const POINTS = [
  { icon: Truck, title: "One view of every vendor", text: "Vehicles, drivers, trips and costs across all your fleet partners." },
  { icon: WifiOff, title: "Works without signal", text: "Drivers keep recording trips and expenses offline; data syncs on reconnect." },
  { icon: ShieldCheck, title: "Secure by design", text: "Strict tenant isolation, role-based access and a tamper-evident audit trail." },
];

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="vms-auth grid min-h-dvh gap-3 bg-background p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      {/* Brand panel: a flat ink card (it inverts to a paper card in dark mode) over a pointer-reactive map. */}
      <aside className="relative hidden flex-col justify-between overflow-hidden rounded-[32px] bg-primary p-12 text-primary-foreground lg:flex">
        <RouteField />
        <div data-keepout className="relative self-start">
          <BrandMark variant="inverted" />
        </div>
        <div className="relative max-w-[30rem]">
          <p data-keepout className="text-[2.25rem] leading-[1.08] font-normal tracking-[-0.015em]">Fleet, finance and compliance in one place.</p>
          <ul className="mt-10 grid max-w-md gap-6">
            {POINTS.map(({ icon: Icon, title, text }) => (
              <li key={title} data-keepout className="flex gap-4">
                <Icon className="mt-0.5 size-5 shrink-0" strokeWidth={1.6} aria-hidden />
                <span>
                  <span className="block text-base font-semibold">{title}</span>
                  <span className="mt-0.5 block text-sm opacity-75">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p data-keepout className="relative self-start text-xs opacity-70">© {new Date().getFullYear()} SMS Logistics · Fleet Management System</p>
      </aside>
      <main className="flex items-center justify-center px-1 py-8 sm:px-8">
        <div className="w-full max-w-[440px]">
          <div className="mb-6 px-2 lg:hidden">
            <BrandMark />
          </div>
          <div className="vms-card p-6 sm:p-8">{children}</div>
        </div>
      </main>
    </div>
  );
}
