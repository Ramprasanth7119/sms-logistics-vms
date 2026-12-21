import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import "./globals.css";
import "@/styles/theme.css";
import { Providers } from "@/components/providers";
import { APPEARANCE_INIT_SCRIPT } from "@/lib/appearance";

// Geist: one enterprise face for text and figures (it has tabular figures); latin-ext carries the rupee sign.
const geist = Geist({ subsets: ["latin", "latin-ext"], variable: "--font-geist", display: "swap" });

export const metadata: Metadata = {
  title: { default: "SMS Logistics VMS — Fleet Management System", template: "%s · SMS Logistics VMS" },
  description: "SMS Logistics fleet management system: fleet, trips, fuel, compliance and finance in one place.",
  icons: { icon: "/favicon.ico" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eef2f9" },
    { media: "(prefers-color-scheme: dark)", color: "#070d1a" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={geist.variable}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-background text-foreground antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
