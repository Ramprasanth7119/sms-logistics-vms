import { ShieldCheck, Truck, WifiOff } from "lucide-react";
import { BrandMark } from "@/components/common/brand";

const POINTS = [
  { icon: Truck, title: "One view of every vendor", text: "Vehicles, drivers, trips and costs across all your fleet partners." },
  { icon: WifiOff, title: "Works without signal", text: "Drivers keep recording trips and expenses offline; data syncs on reconnect." },
  { icon: ShieldCheck, title: "Secure by design", text: "Strict tenant isolation, role-based access and a tamper-evident audit trail." },
];

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <aside className="vms-aurora relative hidden flex-col justify-between overflow-hidden p-12 text-white lg:flex">
        <BrandMark variant="inverted" />
        <div className="max-w-md">
          <h1 className="text-3xl font-semibold leading-tight tracking-tight">Fleet operations, finance and compliance in one place.</h1>
          <ul className="mt-10 grid gap-6">
            {POINTS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/10 ring-1 ring-white/15">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span>
                  <span className="block font-medium">{title}</span>
                  <span className="mt-0.5 block text-sm text-white/70">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-white/50">© {new Date().getFullYear()} SMS Logistics · Vehicle Management System</p>
      </aside>
      <main className="flex items-center justify-center px-4 py-10 sm:px-8">
        <div className="w-full max-w-[400px]">
          <div className="mb-8 lg:hidden">
            <BrandMark />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
