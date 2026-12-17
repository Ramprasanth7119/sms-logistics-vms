import type { Metadata } from "next";
import "./ds.css";

export const metadata: Metadata = {
  title: "Design system",
  description: "Tokens, components and screens for SMS Logistics Fleet Management.",
  robots: { index: false, follow: false },
};

export default function DesignSystemLayout({ children }: { children: React.ReactNode }) {
  return children;
}
