"use client";

/** Page frame for /design-system: sticky top bar with scroll progress, a contents rail that follows the reader, Lenis smooth scroll. */

import * as React from "react";
import Lenis from "lenis";
import { motion, useReducedMotion, useScroll, useSpring } from "framer-motion";
import { Copy, Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { IconButton, Menu, MenuRadio, MenuRadioGroup, Tip } from "./primitives";
import { NotificationBell, Toaster, toast } from "./toast";

export const TOC: { group: string; items: { id: string; label: string }[] }[] = [
  { group: "Screens", items: [{ id: "dashboard", label: "Fleet dashboard" }, { id: "trips", label: "Trips table" }] },
  {
    group: "Components",
    items: [
      { id: "buttons", label: "Buttons" },
      { id: "status", label: "Status and tabs" },
      { id: "forms", label: "Forms" },
      { id: "overlays", label: "Overlays" },
      { id: "toasts", label: "Toasts" },
      { id: "states", label: "States" },
    ],
  },
  {
    group: "Foundations",
    items: [
      { id: "colour", label: "Colour" },
      { id: "type", label: "Type" },
      { id: "shape", label: "Shape and space" },
      { id: "motion", label: "Motion" },
    ],
  },
];

const TOKENS = `--ds-canvas: #ebeae8;\n--ds-surface: #ffffff;\n--ds-inset: #f7f7f6;\n--ds-ink: #151213;\n--ds-o500: #e8692e;\n--ds-o700: #b04a17;\n--ds-ease: cubic-bezier(0.22, 1, 0.36, 1);`;

export function Shell({ children }: { children: React.ReactNode }) {
  const reduce = useReducedMotion();
  const [active, setActive] = React.useState("dashboard");
  const [scrolled, setScrolled] = React.useState(false);
  const lenisRef = React.useRef<Lenis | null>(null);
  const { scrollYProgress } = useScroll();
  const progress = useSpring(scrollYProgress, { stiffness: 200, damping: 40, restDelta: 0.001 });

  React.useEffect(() => {
    if (reduce) return;
    const lenis = new Lenis({
      autoRaf: true,
      autoToggle: true,
      lerp: 0.11,
      anchors: { offset: -92 },
      // Popups and sheets scroll natively.
      prevent: (node) => !!node.closest?.(".ds-pop, [data-lenis-prevent]"),
    });
    lenisRef.current = lenis;
    return () => {
      lenis.destroy();
      lenisRef.current = null;
    };
  }, [reduce]);

  React.useEffect(() => {
    const ids = TOC.flatMap((g) => g.items.map((i) => i.id));
    let raf = 0;
    // The current section is the last one whose top has passed just under the top bar.
    const measure = () => {
      raf = 0;
      setScrolled(window.scrollY > 8);
      let current = ids[0]!;
      const line = window.innerHeight * 0.4;
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) current = id;
      }
      setActive(current);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, []);

  const go = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    const el = document.getElementById(id);
    if (!el) return;
    if (lenisRef.current) lenisRef.current.scrollTo(el, { offset: -92, duration: 1.1 });
    else el.scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
    history.replaceState(null, "", `#${id}`);
  };

  return (
    <div className="ds">
      <header className="ds-topbar" data-scrolled={scrolled}>
        <a className="ds-wordmark" href="#top" onClick={(e) => go(e, "top")}>SMS<span>Logistics</span></a>
        <span className="ds-topbar-crumb">Design system</span>
        <div className="ds-topbar-tools">
          <Tip content="Copy core tokens as CSS">
            <IconButton
              label="Copy core tokens"
              onClick={() => void navigator.clipboard?.writeText(TOKENS).then(() => toast.copied("Core tokens"))}
            >
              <Copy />
            </IconButton>
          </Tip>
          <ThemeMenu />
          <NotificationBell />
          <a href="#trips" onClick={(e) => go(e, "trips")} className="ds-btn ds-btn--primary ds-btn--md">See the table</a>
        </div>
        {!reduce && <motion.span className="ds-progress" style={{ scaleX: progress }} aria-hidden="true" />}
      </header>

      <div className="ds-shell" id="top">
        <nav className="ds-toc" aria-label="On this page">
          {TOC.map((g) => (
            <div key={g.group} className="ds-toc-group">
              <p>{g.group}</p>
              {g.items.map((it) => (
                <a key={it.id} href={`#${it.id}`} aria-current={active === it.id ? "true" : undefined} onClick={(e) => go(e, it.id)}>
                  {active === it.id && (
                    <motion.span layoutId="toc-ind" className="ds-toc-ind" transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 38 }} />
                  )}
                  <span>{it.label}</span>
                </a>
              ))}
            </div>
          ))}
        </nav>
        <main className="ds-main">{children}</main>
      </div>
      <Toaster />
    </div>
  );
}

export function SectionHead({ title, lede, children }: { title: string; lede: string; children?: React.ReactNode }) {
  return (
    <div className="ds-section-head">
      <div>
        <h2 className="ds-h2">{title}</h2>
        <p className="ds-section-lede">{lede}</p>
      </div>
      {children}
    </div>
  );
}

/** Light, dark or the system's choice: the same next-themes setting the app uses, so the choice carries over. */
function ThemeMenu() {
  const { theme, setTheme } = useTheme();
  return (
    <Menu
      trigger={
        <IconButton label="Theme">
          <Sun className="ds-theme-light" />
          <Moon className="ds-theme-dark" />
        </IconButton>
      }
    >
      <MenuRadioGroup label="Theme" value={theme} onChange={setTheme}>
        <MenuRadio value="light" icon={<Sun size={18} />}>Light</MenuRadio>
        <MenuRadio value="dark" icon={<Moon size={18} />}>Dark</MenuRadio>
        <MenuRadio value="system" icon={<Monitor size={18} />}>System</MenuRadio>
      </MenuRadioGroup>
    </Menu>
  );
}
