"use client";

import { useEffect } from "react";
import { useAppearance } from "@/lib/appearance";

/** What the halo wraps: things a click acts on. */
const TARGETS =
  'a[href],button:not(:disabled),[role="button"]:not([aria-disabled="true"]),[role="tab"],[role="menuitem"],[role="menuitemradio"],[role="option"],[role="radio"],[role="checkbox"],[role="switch"],summary,label[for],select,[data-cursor="target"]';
/** Where it steps aside: typing (the text caret says enough) and maps (they have their own cursor). */
const QUIET =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]),textarea,[contenteditable="true"],[contenteditable=""],.maplibregl-canvas,[data-cursor="none"]';
/** Larger than this, a clickable thing (a whole row or panel) keeps the small ring instead of being wrapped. */
const MAX_W = 480;
const MAX_H = 120;
const FREE = 26;
const PAD = 4;

/**
 * The pointer halo. The normal mouse pointer stays (clicks stay exact); a soft ring trails it and, over a
 * button, link, tab or menu item, slides around that control with a light tint, so the person at the
 * screen, or a room watching a big LED screen, sees what a click will press. A click sends out a small
 * burst. Mouse only (never touch), off when the device asks for reduced motion or the person picks the
 * plain pointer in Settings → Appearance. Two elements are made once; React renders nothing.
 */
export function PointerHalo() {
  const { cursor } = useAppearance();
  useEffect(() => {
    if (cursor === "plain") return;
    if (!window.matchMedia("(pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const halo = document.createElement("div");
    halo.className = "vms-halo";
    halo.setAttribute("aria-hidden", "true");
    const burst = document.createElement("div");
    burst.className = "vms-click-ring";
    burst.setAttribute("aria-hidden", "true");
    document.body.append(halo, burst);

    let mx = -100;
    let my = -100;
    let x = mx;
    let y = my;
    let w = FREE;
    let h = FREE;
    let r = FREE / 2;
    let target: Element | null = null;
    let targetRadius = 8;
    let pressed = false;
    let raf = 0;

    const setMode = (mode: "free" | "target" | "quiet" | "off") => {
      if (halo.dataset.mode !== mode) halo.dataset.mode = mode;
    };

    const frame = () => {
      raf = 0;
      let tx = mx;
      let ty = my;
      let tw = FREE;
      let th = FREE;
      let tr = FREE / 2;
      if (target?.isConnected) {
        const b = target.getBoundingClientRect();
        tw = b.width + PAD * 2;
        th = b.height + PAD * 2;
        tx = b.left + b.width / 2 + (mx - (b.left + b.width / 2)) * 0.08;
        ty = b.top + b.height / 2 + (my - (b.top + b.height / 2)) * 0.08;
        tr = Math.min(targetRadius + PAD, th / 2);
      }
      const k = target ? 0.32 : 0.24;
      x += (tx - x) * k;
      y += (ty - y) * k;
      w += (tw - w) * 0.28;
      h += (th - h) * 0.28;
      r += (tr - r) * 0.28;
      const s = pressed ? 0.94 : 1;
      halo.style.transform = `translate3d(${x - w / 2}px, ${y - h / 2}px, 0) scale(${s})`;
      halo.style.width = `${w}px`;
      halo.style.height = `${h}px`;
      halo.style.borderRadius = `${r}px`;
      // Keep animating until it has caught up; then rest (no work while the mouse is still).
      if (Math.abs(tx - x) + Math.abs(ty - y) + Math.abs(tw - w) + Math.abs(th - h) > 0.4) raf = requestAnimationFrame(frame);
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };

    const pick = (el: Element | null) => {
      if (!el || el.closest(QUIET)) {
        target = null;
        setMode("quiet");
        return;
      }
      const hit = el.closest(TARGETS);
      if (hit) {
        const b = hit.getBoundingClientRect();
        if (b.width <= MAX_W && b.height <= MAX_H) {
          if (hit !== target) targetRadius = parseFloat(getComputedStyle(hit).borderTopLeftRadius) || 8;
          target = hit;
          setMode("target");
          return;
        }
      }
      target = null;
      setMode("free");
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const first = mx < -50;
      mx = e.clientX;
      my = e.clientY;
      if (first) {
        x = mx;
        y = my;
      }
      pick(e.target as Element);
      kick();
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      pressed = true;
      burst.style.left = `${e.clientX}px`;
      burst.style.top = `${e.clientY}px`;
      burst.classList.remove("is-on");
      void burst.offsetWidth; // restart the burst on every click
      burst.classList.add("is-on");
      kick();
    };
    const onUp = () => {
      pressed = false;
      kick();
    };
    const onLeave = (e: MouseEvent) => {
      if (!e.relatedTarget) setMode("off");
    };
    const onScroll = () => {
      if (target) kick();
    };

    setMode("off");
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    document.addEventListener("mouseout", onLeave);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      document.removeEventListener("mouseout", onLeave);
      window.removeEventListener("scroll", onScroll, { capture: true });
      halo.remove();
      burst.remove();
    };
  }, [cursor]);
  return null;
}
