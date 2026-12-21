import type { Metadata, Viewport } from "next";
import { Figtree, Inter, Urbanist } from "next/font/google";
import "./globals.css";
import "@/styles/theme.css";
import { Providers } from "@/components/providers";
import { APPEARANCE_INIT_SCRIPT } from "@/lib/appearance";

// Urbanist is the interface face; latin-ext carries the rupee sign. Inter stays for figures compared
// digit by digit (.num), because Urbanist has no tabular figures.
const urbanist = Urbanist({ subsets: ["latin", "latin-ext"], variable: "--font-urbanist", display: "swap" });
const figtree = Figtree({ subsets: ["latin", "latin-ext"], variable: "--font-figtree", display: "swap" });
const inter = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "SMS Logistics VMS — Fleet Management System", template: "%s · SMS Logistics VMS" },
  description: "SMS Logistics fleet management system: fleet, trips, fuel, compliance and finance in one place.",
  icons: { icon: "/favicon.ico" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ebeae8" },
    { media: "(prefers-color-scheme: dark)", color: "#121011" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${figtree.variable} ${urbanist.variable} ${inter.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-background text-foreground antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
