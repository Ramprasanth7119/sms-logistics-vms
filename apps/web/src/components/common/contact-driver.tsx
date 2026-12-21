"use client";

import { MessageCircle, Phone } from "lucide-react";
import type { MouseEvent } from "react";
import { type ContactTrip, driverMessage, telUrl, whatsappUrl } from "@/lib/contact";
import { cn } from "@/lib/utils";

/**
 * Call opens the phone's call app; WhatsApp opens the driver's chat with the message typed in.
 * `nested`: inside a row that is itself a link, where a second link is not allowed, so these are buttons.
 */
export function ContactDriver({ driver, trip, nested = false, className }: { driver: { name: string; phone: string | null } | null | undefined; trip?: ContactTrip | null; nested?: boolean; className?: string }) {
  if (!driver?.phone) return null;
  const chat = whatsappUrl(driver.phone, driverMessage(driver.name, trip));
  const cls = cn(
    "inline-flex items-center gap-1.5 rounded-md border border-border bg-card font-medium text-foreground hover:bg-muted",
    nested ? "h-8 px-2.5 text-xs xl:h-6 xl:gap-1 xl:px-1.5" : "h-9 px-3 text-xs",
  );
  const items = [
    { label: "Call", aria: `Call driver ${driver.name}`, icon: Phone, href: telUrl(driver.phone), newTab: false },
    ...(chat ? [{ label: "WhatsApp", aria: `WhatsApp driver ${driver.name}`, icon: MessageCircle, href: chat, newTab: true }] : []),
  ];
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1.5", className)}>
      {items.map(({ label, aria, icon: Icon, href, newTab }) => {
        const body = (
          <>
            <Icon className="size-3.5 text-primary xl:size-3" aria-hidden />
            {label}
          </>
        );
        if (!nested)
          return (
            <a key={label} href={href} aria-label={aria} className={cls} {...(newTab && { target: "_blank", rel: "noopener noreferrer" })}>
              {body}
            </a>
          );
        const open = (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (newTab) window.open(href, "_blank", "noopener,noreferrer");
          else window.location.href = href;
        };
        return (
          <button key={label} type="button" aria-label={aria} className={cls} onClick={open}>
            {body}
          </button>
        );
      })}
    </span>
  );
}
