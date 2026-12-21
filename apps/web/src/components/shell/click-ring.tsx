"use client";

import { useEffect } from "react";

/**
 * A small ring that grows and fades where the mouse clicks, so people watching a big office screen
 * can follow what the presenter clicked. Mouse only (not touch), and off when the device asks for
 * reduced motion. One element is reused; nothing is rendered by React.
 */
export function ClickRing() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ring = document.createElement("div");
    ring.className = "vms-click-ring";
    ring.setAttribute("aria-hidden", "true");
    document.body.appendChild(ring);
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      ring.style.left = `${e.clientX}px`;
      ring.style.top = `${e.clientY}px`;
      ring.classList.remove("is-on");
      // Restart the animation on every click.
      void ring.offsetWidth;
      ring.classList.add("is-on");
    };
    window.addEventListener("pointerdown", onDown, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onDown);
      ring.remove();
    };
  }, []);
  return null;
}
