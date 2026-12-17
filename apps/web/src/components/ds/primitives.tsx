"use client";

/**
 * Design-system kit for the /design-system route. Built on @base-ui/react (the same primitives as
 * components/ui) with the route's own classes from app/design-system/ds.css. Popups portal to <body>,
 * outside the route's .ds wrapper, so every positioner carries .ds-pop to receive the tokens.
 */

import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Popover as BPopover } from "@base-ui/react/popover";
import { Menu as BMenu } from "@base-ui/react/menu";
import { Select as BSelect } from "@base-ui/react/select";
import { Tooltip as BTooltip } from "@base-ui/react/tooltip";
import { Dialog as BDialog } from "@base-ui/react/dialog";
import { Switch as BSwitch } from "@base-ui/react/switch";
import { Checkbox as BCheckbox } from "@base-ui/react/checkbox";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Radio } from "@base-ui/react/radio";
import { Slider as BSlider } from "@base-ui/react/slider";
import { Check, ChevronDown, CircleAlert, Minus, X } from "lucide-react";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------- Buttons */

type ButtonVariant = "primary" | "accent" | "secondary" | "soft" | "ghost" | "danger" | "danger-solid";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "lg" | "md" | "sm";
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "lg", loading = false, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn("ds-btn", `ds-btn--${variant}`, size !== "lg" && `ds-btn--${size}`, className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      {...rest}
      onClick={loading ? undefined : rest.onClick}
    >
      <span className="ds-btn-label">{children}</span>
      {loading && (
        <span className="ds-btn-spin" aria-hidden="true">
          <span className="ds-spinner" />
        </span>
      )}
    </button>
  );
});

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  tone?: "warm" | "white" | "inset" | "ink" | "accent";
  size?: "lg" | "md" | "sm";
  count?: number;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, tone = "warm", size = "lg", count, className, children, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={count ? `${label}, ${count} new` : label}
      className={cn("ds-icon-btn", tone !== "warm" && `ds-icon-btn--${tone}`, size !== "lg" && `ds-icon-btn--${size}`, className)}
      {...rest}
    >
      {children}
      {count ? <span className="ds-badge-count" aria-hidden="true">{count}</span> : null}
    </button>
  );
});

/* ---------------------------------------------------------------- Status */

export type Tone = "good" | "moving" | "info" | "warning" | "critical" | "neutral";

export function Pill({ tone, dot, children, className }: { tone: Tone; dot?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("ds-pill", `ds-pill--${tone}`, className)}>
      {dot && <i aria-hidden="true" />}
      {children}
    </span>
  );
}

export function Delta({ value, suffix = "%", title }: { value: number; suffix?: string; title?: string }) {
  const dir = value > 0 ? "up" : value < 0 ? "down" : "flat";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return (
    <span className={cn("ds-chip", `ds-chip--${dir}`)} title={title}>
      {sign}
      {Math.abs(value).toFixed(1)}
      {suffix}
    </span>
  );
}

/* ---------------------------------------------------------------- Tabs with a sliding indicator */

export function PillTabs<T extends string>({
  items,
  value,
  onChange,
  label,
  size = "lg",
  id,
}: {
  items: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  size?: "lg" | "md";
  id: string;
}) {
  const reduce = useReducedMotion();
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (i + d + items.length) % items.length;
    onChange(items[next]!.value);
    refs.current[next]?.focus();
  };
  return (
    <div className={cn("ds-ptabs", size === "md" && "ds-ptabs--md")} role="tablist" aria-label={label}>
      {items.map((it, i) => {
        const on = it.value === value;
        return (
          <button
            key={it.value}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            className="ds-ptab"
            onClick={() => onChange(it.value)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {on && (
              <motion.span
                layoutId={`${id}-ind`}
                className="ds-ptab-ind"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40 }}
              />
            )}
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

export function Segmented<T extends string>({
  items,
  value,
  onChange,
  label,
  id,
}: {
  items: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  id: string;
}) {
  const reduce = useReducedMotion();
  return (
    <div className="ds-seg" role="radiogroup" aria-label={label}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <button key={it.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(it.value)}>
            {on && (
              <motion.span
                layoutId={`${id}-seg`}
                className="ds-seg-ind"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 560, damping: 42 }}
              />
            )}
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

export function UnderlineTabs<T extends string>({
  items,
  value,
  onChange,
  label,
  id,
}: {
  items: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  id: string;
}) {
  const reduce = useReducedMotion();
  return (
    <div className="ds-utabs" role="tablist" aria-label={label}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <button key={it.value} type="button" role="tab" aria-selected={on} onClick={() => onChange(it.value)}>
            {it.label}
            {on && (
              <motion.span
                layoutId={`${id}-u`}
                className="ds-utabs-ind"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40 }}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- Overlays */

const POP = "ds-pop ds-positioner";

export function Tip({ content, children, side = "top" }: { content: React.ReactNode; children: React.ReactElement; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <BTooltip.Root>
      <BTooltip.Trigger delay={250} render={children} />
      <BTooltip.Portal>
        <BTooltip.Positioner side={side} sideOffset={8} className={POP}>
          <BTooltip.Popup className="ds-tooltip">{content}</BTooltip.Popup>
        </BTooltip.Positioner>
      </BTooltip.Portal>
    </BTooltip.Root>
  );
}

export function Popover({
  trigger,
  children,
  align = "start",
  side = "bottom",
  pad = true,
  open,
  onOpenChange,
  openOnHover,
  className,
}: {
  trigger: React.ReactElement;
  children: React.ReactNode;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  pad?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  openOnHover?: boolean;
  className?: string;
}) {
  return (
    <BPopover.Root open={open} onOpenChange={onOpenChange ? (o) => onOpenChange(o) : undefined}>
      <BPopover.Trigger render={trigger} openOnHover={openOnHover} delay={openOnHover ? 180 : undefined} />
      <BPopover.Portal>
        <BPopover.Positioner side={side} align={align} sideOffset={10} className={POP}>
          <BPopover.Popup className={cn("ds-popup", pad && "ds-popup--pad", className)}>{children}</BPopover.Popup>
        </BPopover.Positioner>
      </BPopover.Portal>
    </BPopover.Root>
  );
}
export const PopoverTitle = BPopover.Title;
export const PopoverDescription = BPopover.Description;
export const PopoverClose = BPopover.Close;

export function Menu({ trigger, children, align = "end" }: { trigger: React.ReactElement; children: React.ReactNode; align?: "start" | "center" | "end" }) {
  return (
    <BMenu.Root>
      <BMenu.Trigger render={trigger} />
      <BMenu.Portal>
        <BMenu.Positioner align={align} sideOffset={10} className={POP}>
          <BMenu.Popup className="ds-popup">{children}</BMenu.Popup>
        </BMenu.Positioner>
      </BMenu.Portal>
    </BMenu.Root>
  );
}

export function MenuItem({
  icon,
  children,
  kbd,
  danger,
  disabled,
  onSelect,
}: {
  icon?: React.ReactNode;
  children: React.ReactNode;
  kbd?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
}) {
  return (
    <BMenu.Item className={cn("ds-menu-item", danger && "ds-menu-item--danger")} disabled={disabled} onClick={onSelect}>
      {icon}
      <span>{children}</span>
      {kbd && <span className="ds-kbd">{kbd}</span>}
    </BMenu.Item>
  );
}

export function MenuCheck({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <BMenu.CheckboxItem className="ds-menu-item" checked={checked} onCheckedChange={(v) => onChange(v)} closeOnClick={false}>
      <span>{children}</span>
      <BMenu.CheckboxItemIndicator className="ds-menu-item-check" keepMounted={false}>
        <Check size={16} strokeWidth={2.2} />
      </BMenu.CheckboxItemIndicator>
    </BMenu.CheckboxItem>
  );
}

/** One choice of several in a menu (role menuitemradio); the menu stays open so the change is seen. */
export function MenuRadioGroup<T extends string>({ label, value, onChange, children }: { label: string; value: T | undefined; onChange: (v: T) => void; children: React.ReactNode }) {
  return (
    <BMenu.RadioGroup aria-label={label} value={value} onValueChange={(v) => onChange(v as T)}>
      {children}
    </BMenu.RadioGroup>
  );
}

export function MenuRadio({ value, icon, children }: { value: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <BMenu.RadioItem className="ds-menu-item" value={value} closeOnClick={false}>
      {icon}
      <span>{children}</span>
      <BMenu.RadioItemIndicator className="ds-menu-item-check" keepMounted={false}>
        <Check size={16} strokeWidth={2.2} />
      </BMenu.RadioItemIndicator>
    </BMenu.RadioItem>
  );
}

export const MenuSeparator = () => <BMenu.Separator className="ds-menu-sep" />;
export const MenuLabel = ({ children }: { children: React.ReactNode }) => (
  <BMenu.Group>
    <BMenu.GroupLabel className="ds-menu-label">{children}</BMenu.GroupLabel>
  </BMenu.Group>
);

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <BDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <BDialog.Portal>
        <div className="ds-pop">
          <BDialog.Backdrop className="ds-backdrop" />
          <BDialog.Popup className="ds-dialog">
            <BDialog.Title className="ds-dialog-title">{title}</BDialog.Title>
            {description && <BDialog.Description className="ds-dialog-desc">{description}</BDialog.Description>}
            {children}
            {footer && <div className="ds-dialog-foot">{footer}</div>}
          </BDialog.Popup>
        </div>
      </BDialog.Portal>
    </BDialog.Root>
  );
}

export function Sheet({
  open,
  onOpenChange,
  title,
  subtitle,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <BDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <BDialog.Portal>
        <div className="ds-pop">
          <BDialog.Backdrop className="ds-backdrop" />
          <BDialog.Popup className="ds-sheet">
            <div className="ds-sheet-head">
              <div>
                <BDialog.Title className="ds-dialog-title">{title}</BDialog.Title>
                {subtitle && <BDialog.Description className="ds-popup-sub">{subtitle}</BDialog.Description>}
              </div>
              <BDialog.Close render={<IconButton label="Close" tone="inset" size="md"><X /></IconButton>} />
            </div>
            <div className="ds-sheet-body" data-lenis-prevent>{children}</div>
            {footer && <div className="ds-sheet-foot">{footer}</div>}
          </BDialog.Popup>
        </div>
      </BDialog.Portal>
    </BDialog.Root>
  );
}

/* ---------------------------------------------------------------- Form controls */

export function Field({
  label,
  optional,
  hint,
  error,
  htmlFor,
  className,
  children,
}: {
  label: string;
  optional?: boolean;
  hint?: string;
  error?: string | null;
  htmlFor: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("ds-field", className)}>
      <label className="ds-field-label" htmlFor={htmlFor}>
        {label}
        {optional && <small>Optional</small>}
      </label>
      {children}
      {error ? (
        <motion.p
          id={`${htmlFor}-msg`}
          className="ds-error"
          role="alert"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        >
          <CircleAlert aria-hidden="true" />
          {error}
        </motion.p>
      ) : hint ? (
        <p id={`${htmlFor}-msg`} className="ds-hint">{hint}</p>
      ) : null}
    </div>
  );
}

export function Select<T extends string>({
  id,
  value,
  onChange,
  items,
  placeholder,
  invalid,
  describedBy,
}: {
  id: string;
  value: T | null;
  onChange: (v: T) => void;
  items: { value: T; label: string; note?: string }[];
  placeholder: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <BSelect.Root
      value={value}
      onValueChange={(v) => v !== null && onChange(v as T)}
      items={items.map((i) => ({ value: i.value, label: i.label }))}
    >
      <BSelect.Trigger id={id} className="ds-select-trigger" aria-invalid={invalid || undefined} aria-describedby={describedBy}>
        <BSelect.Value placeholder={placeholder} />
        <ChevronDown aria-hidden="true" />
      </BSelect.Trigger>
      <BSelect.Portal>
        <BSelect.Positioner sideOffset={8} alignItemWithTrigger={false} className={POP}>
          <BSelect.Popup className="ds-popup ds-select-popup" data-lenis-prevent>
            <BSelect.List>
              {items.map((it) => (
                <BSelect.Item key={it.value} value={it.value} className="ds-select-item">
                  <BSelect.ItemText>{it.label}</BSelect.ItemText>
                  {it.note && <span className="ds-muted" style={{ fontSize: 12, marginLeft: "auto" }}>{it.note}</span>}
                  <BSelect.ItemIndicator>
                    <Check aria-hidden="true" />
                  </BSelect.ItemIndicator>
                </BSelect.Item>
              ))}
            </BSelect.List>
          </BSelect.Popup>
        </BSelect.Positioner>
      </BSelect.Portal>
    </BSelect.Root>
  );
}

export function Switch({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label?: string; id?: string }) {
  return (
    <BSwitch.Root id={id} checked={checked} onCheckedChange={(v) => onChange(v)} className="ds-switch" aria-label={label}>
      <BSwitch.Thumb className="ds-switch-thumb" />
    </BSwitch.Root>
  );
}

export function Checkbox({
  checked,
  indeterminate,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <BCheckbox.Root
      checked={checked}
      indeterminate={indeterminate}
      onCheckedChange={(v) => onChange(v)}
      className="ds-check"
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
    >
      <BCheckbox.Indicator>
        {indeterminate ? <Minus strokeWidth={3} /> : <Check strokeWidth={3} />}
      </BCheckbox.Indicator>
    </BCheckbox.Root>
  );
}

export function ChoiceGroup<T extends string>({
  value,
  onChange,
  items,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  items: { value: T; title: string; note: string }[];
  label: string;
}) {
  return (
    <RadioGroup value={value} onValueChange={(v) => onChange(v as T)} className="ds-choice-grid" aria-label={label}>
      {items.map((it) => (
        <Radio.Root key={it.value} value={it.value} className="ds-choice">
          <span className="ds-choice-dot" aria-hidden="true">
            <Radio.Indicator render={<i />} />
          </span>
          <b>{it.title}</b>
          <small>{it.note}</small>
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step,
  label,
  format,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  label: string;
  format: (v: number) => string;
}) {
  return (
    <div>
      <BSlider.Root value={value} onValueChange={(v) => onChange(v as number)} min={min} max={max} step={step} aria-label={label}>
        <BSlider.Control className="ds-slider">
          <BSlider.Track className="ds-slider-track">
            <BSlider.Indicator className="ds-slider-ind" />
            <BSlider.Thumb className="ds-slider-thumb" getAriaValueText={(_f, v) => format(v)} />
          </BSlider.Track>
        </BSlider.Control>
      </BSlider.Root>
      <div className="ds-slider-scale">
        <span>{format(min)}</span>
        <span>{format(max)}</span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Numbers that count to their value */

export function CountUp({ value, format = (n: number) => Math.round(n).toLocaleString("en-IN"), duration = 0.9 }: { value: number; format?: (n: number) => string; duration?: number }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = React.useState(value);
  const from = React.useRef(value);
  const ref = React.useRef<HTMLSpanElement>(null);
  const seen = React.useRef(false);

  React.useEffect(() => {
    if (reduce) return;
    let raf = 0;
    const run = (start: number) => {
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / (duration * 1000));
        const e = 1 - Math.pow(1 - k, 4);
        setShown(start + (value - start) * e);
        if (k < 1) raf = requestAnimationFrame(step);
        else from.current = value;
      };
      raf = requestAnimationFrame(step);
    };
    if (!seen.current) {
      const el = ref.current;
      if (!el) return;
      const io = new IntersectionObserver(([entry]) => {
        if (entry?.isIntersecting) {
          seen.current = true;
          io.disconnect();
          run(value * 0.6);
        }
      }, { threshold: 0.4 });
      io.observe(el);
      return () => { io.disconnect(); cancelAnimationFrame(raf); };
    }
    run(from.current);
    return () => cancelAnimationFrame(raf);
  }, [value, reduce, duration]);

  return <span ref={ref} className="ds-num">{format(reduce ? value : shown)}</span>;
}

/* ---------------------------------------------------------------- Entrance on scroll */

/** The app's own theme: next-themes puts `dark` on <html>. False on the server and in the first client render. */
function watchTheme(onChange: () => void) {
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => mo.disconnect();
}
const appIsDark = () => document.documentElement.classList.contains("dark");
export function useAppDark(): boolean {
  return React.useSyncExternalStore(watchTheme, appIsDark, () => false);
}

export function Reveal({ children, delay = 0, className, as = "div" }: { children: React.ReactNode; delay?: number; className?: string; as?: "div" | "section" | "article" }) {
  const reduce = useReducedMotion();
  const Comp = motion[as];
  if (reduce) return React.createElement(as, { className }, children);
  return (
    <Comp
      className={className}
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -8% 0px" }}
      transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1], delay }}
    >
      {children}
    </Comp>
  );
}
