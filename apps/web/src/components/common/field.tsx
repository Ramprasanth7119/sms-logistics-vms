import { type ComponentProps, forwardRef, useId } from "react";
import { cn } from "@/lib/utils";

interface FieldProps {
  label: string;
  error?: string;
  hint?: string;
  children: (id: string, describedBy: string | undefined) => React.ReactNode;
  className?: string;
}

/** Label + control + hint/error, wired for screen readers. */
export function Field({ label, error, hint, children, className }: FieldProps) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)] content-start gap-2", className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink-2">
        {label}
      </label>
      {children(id, describedBy)}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[0.8125rem] text-status-critical">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-[0.8125rem] text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

const controlClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-card px-4 text-[0.9375rem] text-foreground outline-none transition-[border-color] duration-[120ms] placeholder:text-subtle hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-ink-4 aria-invalid:border-status-critical";

export const TextInput = forwardRef<HTMLInputElement, ComponentProps<"input">>(function TextInput({ className, ...props }, ref) {
  return <input ref={ref} className={cn(controlClass, className)} {...props} />;
});

export const NativeSelect = forwardRef<HTMLSelectElement, ComponentProps<"select">>(function NativeSelect({ className, ...props }, ref) {
  return <select ref={ref} className={cn(controlClass, "vms-select truncate pr-10", className)} {...props} />;
});

/** The form-level error under a form (the server's answer or a check that is not one field's). */
export function FormError({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p role="alert" className={cn("tone-critical rounded-md px-4 py-3 text-sm", className)}>
      {children}
    </p>
  );
}
