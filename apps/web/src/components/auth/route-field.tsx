"use client";

import { useEffect, useRef } from "react";
import { BOX, onLand, TOWNS } from "@/components/common/tn-map";

const GAP = 22; // px between dots
const REACH = 120; // px around the pointer that responds
const TRAIL_MS = 700; // how long a route trail stays
const SNAP = 36; // px within which the readout names a town

const fmt = (lat: number, lon: number) => `${lat.toFixed(2)}° N, ${lon.toFixed(2)}° E`;

/**
 * The sign-in brand panel's map: a dot field of Tamil Nadu with its towns. The pointer acts like a
 * vehicle on it (nearby dots lift, a short route trail follows) and the readout gives the position.
 * Elements marked data-keepout are left clear. Cost: one 2D canvas; the base map is drawn once, frames run only while the pointer moves or a
 * trail fades, and touch screens get the still map. Purely decorative (aria-hidden).
 */
export function RouteField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const readout = readoutRef.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !readout || !host || !ctx) return;

    const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const base = document.createElement("canvas");
    const bctx = base.getContext("2d");
    if (!bctx) return;

    let w = 0;
    let h = 0;
    let dpr = 1;
    let ink = "#fff";
    let brand = "#e8692e";
    // Projection from latitude/longitude to panel pixels ("contain" fit, centred).
    let scale = 1;
    let ox = 0;
    let oy = 0;
    let towns: { name: string; x: number; y: number; lat: number; lon: number }[] = [];
    let pointer: { x: number; y: number } | null = null;
    let trail: { x: number; y: number; t: number }[] = [];
    let frame = 0;
    let lastLabel = "";
    // Text blocks the map keeps clear of, so nothing draws or moves under words being read.
    let keepout: DOMRect[] = [];

    function clipAround(c: CanvasRenderingContext2D) {
      c.beginPath();
      c.rect(0, 0, w, h);
      for (const r of keepout) c.rect(r.x - 10, r.y - 8, r.width + 20, r.height + 16);
      c.clip("evenodd");
    }

    const project = (lat: number, lon: number) => ({ x: ox + (lon - BOX.w) * scale, y: oy + (BOX.n - lat) * scale });
    const unproject = (x: number, y: number) => ({ lat: BOX.n - (y - oy) / scale, lon: BOX.w + (x - ox) / scale });

    function setLabel(text: string) {
      if (text !== lastLabel && readout) {
        readout.textContent = text;
        lastLabel = text;
      }
    }

    function drawBase() {
      if (!bctx) return;
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bctx.clearRect(0, 0, w, h);
      bctx.save();
      clipAround(bctx);
      bctx.fillStyle = ink;
      for (let y = GAP / 2; y < h; y += GAP) {
        for (let x = GAP / 2; x < w; x += GAP) {
          const at = unproject(x, y);
          const land = onLand(at.lon, at.lat);
          bctx.globalAlpha = land ? 0.3 : 0.05;
          bctx.beginPath();
          bctx.arc(x, y, land ? 1.4 : 1, 0, Math.PI * 2);
          bctx.fill();
        }
      }
      bctx.globalAlpha = 0.7;
      for (const t of towns) {
        bctx.beginPath();
        bctx.arc(t.x, t.y, 2.5, 0, Math.PI * 2);
        bctx.fill();
      }
      bctx.restore();
    }

    function setup() {
      if (!canvas || !host) return;
      w = host.clientWidth;
      h = host.clientHeight;
      // Hidden panel (phones, narrow windows): nothing to draw until the observer sees it again.
      if (w === 0 || h === 0) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const c of [canvas, base]) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      const styles = getComputedStyle(host);
      ink = styles.color;
      brand = getComputedStyle(document.documentElement).getPropertyValue("--brand").trim() || brand;
      const pad = 48;
      scale = Math.min((w - pad * 2) / (BOX.e - BOX.w), (h - pad * 2) / (BOX.n - BOX.s));
      ox = (w - (BOX.e - BOX.w) * scale) / 2;
      oy = (h - (BOX.n - BOX.s) * scale) / 2;
      towns = TOWNS.map((t) => ({ ...t, ...project(t.lat, t.lon) }));
      const origin = host.getBoundingClientRect();
      keepout = Array.from(host.querySelectorAll("[data-keepout]"), (el) => {
        const r = el.getBoundingClientRect();
        return new DOMRect(r.x - origin.x, r.y - origin.y, r.width, r.height);
      });
      drawBase();
      draw(performance.now());
    }

    function draw(now: number) {
      if (!ctx || w === 0 || h === 0) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas!.width, canvas!.height);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.save();
      clipAround(ctx);

      if (pointer) {
        // Only the dots inside the reach are redrawn.
        const { x: px, y: py } = pointer;
        ctx.fillStyle = ink;
        const c0 = Math.max(0, Math.floor((px - REACH) / GAP));
        const c1 = Math.ceil((px + REACH) / GAP);
        const r0 = Math.max(0, Math.floor((py - REACH) / GAP));
        const r1 = Math.ceil((py + REACH) / GAP);
        for (let r = r0; r <= r1; r++) {
          const y = GAP / 2 + r * GAP;
          if (y > h) break;
          for (let c = c0; c <= c1; c++) {
            const x = GAP / 2 + c * GAP;
            if (x > w) break;
            const d = Math.hypot(x - px, y - py);
            if (d >= REACH) continue;
            const k = (1 - d / REACH) ** 2;
            ctx.globalAlpha = 0.12 + 0.5 * k;
            ctx.beginPath();
            ctx.arc(x, y, 1 + 1.4 * k, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      }

      // Route trail: older segments fade out.
      trail = trail.filter((p) => now - p.t < TRAIL_MS);
      if (trail.length > 1) {
        ctx.strokeStyle = brand;
        ctx.lineWidth = 1.5;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (let i = 1; i < trail.length; i++) {
          ctx.globalAlpha = 1 - (now - trail[i].t) / TRAIL_MS;
          ctx.beginPath();
          ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
          ctx.lineTo(trail[i].x, trail[i].y);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      if (pointer) {
        let near: (typeof towns)[number] | null = null;
        let best = SNAP;
        for (const t of towns) {
          const d = Math.hypot(t.x - pointer.x, t.y - pointer.y);
          if (d < best) {
            best = d;
            near = t;
          }
        }
        ctx.fillStyle = brand;
        if (near) {
          ctx.beginPath();
          ctx.arc(near.x, near.y, 4, 0, Math.PI * 2);
          ctx.fill();
          setLabel(`${near.name} · ${fmt(near.lat, near.lon)}`);
        } else {
          const at = unproject(pointer.x, pointer.y);
          setLabel(onLand(at.lon, at.lat) ? fmt(at.lat, at.lon) : "Tamil Nadu");
        }
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    function tick(now: number) {
      draw(now);
      // Keep going only while a trail is fading; a resting pointer costs nothing.
      frame = trail.length > 0 ? requestAnimationFrame(tick) : 0;
    }
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };

    function onMove(e: PointerEvent) {
      if (!fine.matches || e.pointerType !== "mouse") return;
      const rect = host!.getBoundingClientRect();
      pointer = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (!still.matches) trail.push({ ...pointer, t: performance.now() });
      if (trail.length > 64) trail = trail.slice(-64);
      wake();
    }
    function onLeave() {
      pointer = null;
      setLabel("Tamil Nadu");
      wake();
    }

    setup();
    // Web fonts change the text blocks' size once they load.
    void document.fonts?.ready.then(() => setup());
    const resize = new ResizeObserver(() => setup());
    resize.observe(host);
    // Light/dark switches recolour the map (the panel inverts).
    const theme = new MutationObserver(() => setup());
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    host.addEventListener("pointermove", onMove, { passive: true });
    host.addEventListener("pointerleave", onLeave);

    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      theme.disconnect();
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <>
      <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 size-full" />
      <p ref={readoutRef} aria-hidden data-keepout className="pointer-events-none absolute right-12 bottom-12 text-xs tabular-nums opacity-70">
        Tamil Nadu
      </p>
    </>
  );
}
