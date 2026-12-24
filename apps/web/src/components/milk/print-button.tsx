"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Print or save the page as PDF. The page is printed in the light theme (dark ink on white paper),
 * then the chosen theme comes back. The sidebar, top bar and buttons are left out (theme.css @media print).
 */
export function PrintButton({ label = "Print / PDF" }: { label?: string }) {
  const print = () => {
    const root = document.documentElement;
    const dark = root.classList.contains("dark");
    const restore = () => {
      if (dark) root.classList.add("dark");
      window.removeEventListener("afterprint", restore);
    };
    if (dark) root.classList.remove("dark");
    window.addEventListener("afterprint", restore);
    // Let the light theme paint before the print dialog takes the picture.
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  };
  return (
    <Button variant="outline" size="sm" className="no-print" onClick={print}>
      <Printer aria-hidden /> {label}
    </Button>
  );
}
