"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { type LoginResponse, loginRequest, mfaVerifyRequest, otpRequest, otpVerifyRequest } from "@vms/contracts";
import { ArrowLeft, KeyRound, Loader2, Smartphone } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { Field, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { api, ApiError, errorMessage } from "@/lib/api/client";
import { isTokens, useSession } from "@/lib/auth/session";
import { cn } from "@/lib/utils";

type Step = { kind: "credentials" } | { kind: "mfa"; mfaToken: string } | { kind: "otp-code"; phone: string };

function safeNext(next: string | null): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
}

function LoginScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const { status, accept } = useSession();
  const [method, setMethod] = useState<"email" | "phone">("email");
  const [step, setStep] = useState<Step>({ kind: "credentials" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status === "authenticated") router.replace(safeNext(params.get("next")));
  }, [status, router, params]);

  const finish = (res: LoginResponse) => {
    if (isTokens(res)) {
      accept(res);
      router.replace(res.me.mfaSetupRequired ? "/settings/security?setup=mfa" : safeNext(params.get("next")));
    } else {
      setStep({ kind: "mfa", mfaToken: res.mfaToken });
    }
  };

  return (
    <div>
      <h2 className="text-2xl font-semibold tracking-tight">
        {step.kind === "mfa" ? "Two-factor verification" : step.kind === "otp-code" ? "Enter your code" : "Sign in"}
      </h2>
      <p className="mt-1.5 text-sm text-muted-foreground">
        {step.kind === "mfa"
          ? "Enter the 6-digit code from your authenticator app, or a recovery code."
          : step.kind === "otp-code"
            ? `We sent a 6-digit code to ${step.phone}.`
            : "Welcome back. Sign in to your organization."}
      </p>

      {error && (
        <div role="alert" className="mt-6 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2.5 text-sm text-status-critical">
          {error}
        </div>
      )}

      {step.kind === "credentials" && (
        <>
          <div role="tablist" aria-label="Sign-in method" className="mt-6 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
            {(
              [
                { key: "email", label: "Email", icon: KeyRound },
                { key: "phone", label: "Driver (phone)", icon: Smartphone },
              ] as const
            ).map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                role="tab"
                type="button"
                aria-selected={method === key}
                onClick={() => {
                  setMethod(key);
                  setError(null);
                }}
                className={cn(
                  "inline-flex h-9 items-center justify-center gap-2 rounded-md text-sm font-medium text-muted-foreground transition-colors",
                  method === key && "bg-card text-foreground shadow-sm",
                )}
              >
                <Icon className="size-4" aria-hidden />
                {label}
              </button>
            ))}
          </div>
          {method === "email" ? (
            <EmailForm onDone={finish} onError={setError} />
          ) : (
            <PhoneForm onSent={(phone) => setStep({ kind: "otp-code", phone })} onError={setError} />
          )}
        </>
      )}
      {step.kind === "mfa" && <MfaForm mfaToken={step.mfaToken} onDone={finish} onError={setError} onBack={() => setStep({ kind: "credentials" })} />}
      {step.kind === "otp-code" && <OtpForm phone={step.phone} onDone={finish} onError={setError} onBack={() => setStep({ kind: "credentials" })} />}
    </div>
  );
}

function EmailForm({ onDone, onError }: { onDone: (r: LoginResponse) => void; onError: (e: string | null) => void }) {
  const form = useForm<z.input<typeof loginRequest>>({ resolver: zodResolver(loginRequest) });
  const submit = form.handleSubmit(async (values) => {
    onError(null);
    try {
      onDone(await api<LoginResponse>("/auth/login", { method: "POST", body: values, noRetry: true }));
    } catch (err) {
      onError(errorMessage(err));
    }
  });
  return (
    <form onSubmit={submit} className="mt-6 grid gap-4" noValidate>
      <Field label="Work email" error={form.formState.errors.email?.message}>
        {(id, d) => <TextInput id={id} aria-describedby={d} type="email" autoComplete="username" autoFocus aria-invalid={!!form.formState.errors.email} {...form.register("email")} />}
      </Field>
      <Field label="Password" error={form.formState.errors.password?.message}>
        {(id, d) => <TextInput id={id} aria-describedby={d} type="password" autoComplete="current-password" aria-invalid={!!form.formState.errors.password} {...form.register("password")} />}
      </Field>
      <div className="-mt-1 text-right">
        <Link href="/forgot-password" className="text-sm font-medium text-primary hover:underline">
          Forgot password?
        </Link>
      </div>
      <Button type="submit" size="lg" className="h-10 vms-shine" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting && <Loader2 className="animate-spin" aria-hidden />}
        Sign in
      </Button>
    </form>
  );
}

function PhoneForm({ onSent, onError }: { onSent: (phone: string) => void; onError: (e: string | null) => void }) {
  const form = useForm<z.input<typeof otpRequest>>({ resolver: zodResolver(otpRequest), defaultValues: { phone: "+91" } });
  const submit = form.handleSubmit(async (values) => {
    onError(null);
    try {
      await api("/auth/otp/request", { method: "POST", body: values, noRetry: true });
      onSent(values.phone);
    } catch (err) {
      onError(errorMessage(err));
    }
  });
  return (
    <form onSubmit={submit} className="mt-6 grid gap-4" noValidate>
      <Field label="Mobile number" hint="Include the country code, e.g. +91 98765 43210." error={form.formState.errors.phone?.message}>
        {(id, d) => <TextInput id={id} aria-describedby={d} type="tel" inputMode="tel" autoComplete="tel" autoFocus {...form.register("phone", { setValueAs: (v: string) => v.replace(/[\s-]/g, "") })} />}
      </Field>
      <Button type="submit" size="lg" className="h-10" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting && <Loader2 className="animate-spin" aria-hidden />}
        Send code
      </Button>
    </form>
  );
}

function CodeForm({
  label,
  autoComplete,
  submitLabel,
  onSubmit,
  onBack,
}: {
  label: string;
  autoComplete: string;
  submitLabel: string;
  onSubmit: (code: string) => Promise<void>;
  onBack: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="mt-6 grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await onSubmit(code.trim());
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={label}>
        {(id) => (
          <TextInput
            id={id}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            autoComplete={autoComplete}
            autoFocus
            maxLength={11}
            className="h-12 text-center text-lg tracking-[0.35em]"
          />
        )}
      </Field>
      <Button type="submit" size="lg" className="h-10" disabled={busy || code.trim().length < 6}>
        {busy && <Loader2 className="animate-spin" aria-hidden />}
        {submitLabel}
      </Button>
      <Button type="button" variant="ghost" onClick={onBack}>
        <ArrowLeft aria-hidden /> Back
      </Button>
    </form>
  );
}

function MfaForm(props: { mfaToken: string; onDone: (r: LoginResponse) => void; onError: (e: string | null) => void; onBack: () => void }) {
  return (
    <CodeForm
      label="Verification code"
      autoComplete="one-time-code"
      submitLabel="Verify"
      onBack={props.onBack}
      onSubmit={async (code) => {
        props.onError(null);
        const parsed = mfaVerifyRequest.safeParse({ mfaToken: props.mfaToken, code });
        if (!parsed.success) return props.onError("Enter the 6-digit code or a recovery code.");
        try {
          props.onDone(await api<LoginResponse>("/auth/mfa/verify", { method: "POST", body: parsed.data, noRetry: true }));
        } catch (err) {
          props.onError(err instanceof ApiError && err.code === "mfa_invalid" ? "That code is not valid. Try the latest code." : errorMessage(err));
        }
      }}
    />
  );
}

function OtpForm(props: { phone: string; onDone: (r: LoginResponse) => void; onError: (e: string | null) => void; onBack: () => void }) {
  return (
    <CodeForm
      label="6-digit code"
      autoComplete="one-time-code"
      submitLabel="Sign in"
      onBack={props.onBack}
      onSubmit={async (code) => {
        props.onError(null);
        const parsed = otpVerifyRequest.safeParse({ phone: props.phone, code });
        if (!parsed.success) return props.onError("Enter the 6-digit code.");
        try {
          props.onDone(await api<LoginResponse>("/auth/otp/verify", { method: "POST", body: parsed.data, noRetry: true }));
        } catch (err) {
          props.onError(err instanceof ApiError && err.code === "otp_invalid" ? "That code is incorrect or has expired." : errorMessage(err));
        }
      }}
    />
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginScreen />
    </Suspense>
  );
}
