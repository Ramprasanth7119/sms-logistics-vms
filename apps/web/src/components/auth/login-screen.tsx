"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { type LoginResponse, loginRequest, type MeResponse, mfaVerifyRequest, otpRequest, otpVerifyRequest } from "@vms/contracts";
import { ArrowLeft, KeyRound, Loader2, Smartphone } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { Field, TextInput } from "@/components/common/field";
import { PasswordInput } from "@/components/common/password-input";
import { Button } from "@/components/ui/button";
import { api, ApiError, errorMessage } from "@/lib/api/client";
import { safeNext } from "@/lib/auth/safe-next";
import { isTokens, useSession, useUnsyncedNotice } from "@/lib/auth/session";
import { isMilkDesk } from "@/lib/milk/access";
import { CLIENT_HOME, deskHome, isClientRole, isDeskRole, isFinanceRole } from "@/components/shell/nav";
import { onTabListKeyDown } from "@/components/common/tabs";

type Step = { kind: "credentials" } | { kind: "mfa"; mfaToken: string } | { kind: "otp-code"; phone: string };

/** Who may use the Finance portal: the finance role, or anyone who can see the books or pay advances. */
const hasFinanceAccess = (permissions: readonly string[]) => permissions.includes("finance.read") || permissions.includes("advance.pay");

/**
 * The sign-in screen. `portal="finance"` is the Finance login (/finance-login): email only, lands on
 * the finance dashboard, and turns away accounts without finance access. The main login sends the
 * finance role to the finance dashboard too.
 */
export function LoginScreen({ portal = "main" }: { portal?: "main" | "finance" }) {
  const router = useRouter();
  const params = useSearchParams();
  const { status, accept, me, signOut } = useSession();
  const finance = portal === "finance";
  const [method, setMethod] = useState<"email" | "phone">("email");
  const [step, setStep] = useState<Step>({ kind: "credentials" });
  const [error, setError] = useState<string | null>(null);
  const unsent = useUnsyncedNotice();
  const landingFor = (m: Pick<MeResponse, "membership"> | null | undefined) =>
    isClientRole(m?.membership?.roleKey) ? CLIENT_HOME : isDeskRole(m?.membership?.roleKey) ? deskHome(isMilkDesk(m)) : finance || isFinanceRole(m?.membership?.roleKey) ? "/finance-dashboard" : "/dashboard";

  // One browser holds one session, shared by both sign-in pages. If the open session belongs to the
  // other portal, say whose it is instead of silently going in as that user.
  const [signingIn, setSigningIn] = useState(false);
  const otherSession = status === "authenticated" && !!me && finance !== isFinanceRole(me.membership?.roleKey);

  useEffect(() => {
    if (status !== "authenticated" || signingIn || otherSession) return;
    router.replace(safeNext(params.get("next"), landingFor(me)));
    // landingFor only reads `me` and `finance`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, router, params, me, finance, otherSession, signingIn]);

  const finish = async (res: LoginResponse) => {
    if (isTokens(res)) {
      setSigningIn(true);
      if (finance && !hasFinanceAccess(res.me.permissions)) {
        // signed in, but not for the finance portal: end the session at once
        accept(res);
        await signOut();
        setSigningIn(false);
        setStep({ kind: "credentials" });
        setError("This account has no finance access. Use the main sign-in page.");
        return;
      }
      accept(res);
      router.replace(res.me.mfaSetupRequired ? "/settings/security?setup=mfa" : safeNext(params.get("next"), landingFor(res.me)));
    } else {
      setStep({ kind: "mfa", mfaToken: res.mfaToken });
    }
  };

  if (otherSession && !signingIn) {
    const canContinue = !finance || hasFinanceAccess(me.permissions);
    return (
      <div>
        <h1 className="text-[1.75rem] leading-[1.15] font-medium tracking-[-0.01em]">Already signed in</h1>
        <p className="mt-1.5 text-sm text-ink-3">
          This browser is signed in as <span className="font-medium text-foreground">{me.user.email ?? me.user.name}</span>. To use a different account,
          sign out first. To keep both open, use a private window for one of them.
        </p>
        <div className="mt-6 grid gap-2">
          <Button type="button" onClick={() => void signOut()}>
            Sign out and use another account
          </Button>
          {canContinue && (
            <Button type="button" variant="outline" onClick={() => router.replace(landingFor(me))}>
              Continue as this user
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-[1.75rem] leading-[1.15] font-medium tracking-[-0.01em]">
        {step.kind === "mfa" ? "Two-factor verification" : step.kind === "otp-code" ? "Enter your code" : finance ? "Finance sign in" : "Sign in"}
      </h1>
      <p className="mt-1.5 text-sm text-ink-3">
        {step.kind === "mfa"
          ? "Enter the 6-digit code from your authenticator app, or a recovery code."
          : step.kind === "otp-code"
            ? `We sent a 6-digit code to ${step.phone}.`
            : finance
              ? "Advances, payments, billing and reports — for the accounts team."
              : "Welcome back. Sign in to your organization."}
      </p>

      {error && (
        <div role="alert" className="tone-critical mt-6 rounded-md px-4 py-3 text-sm">
          {error}
        </div>
      )}

      {unsent && step.kind === "credentials" && (
        <div role="status" className="mt-6 rounded-md bg-surface-inset px-4 py-3 text-sm">
          {unsent.name} has {unsent.count} unsynced change{unsent.count === 1 ? "" : "s"} on this device. Sign in again as {unsent.name} to send {unsent.count === 1 ? "it" : "them"}.
        </div>
      )}

      {step.kind === "credentials" && (
        <>
          {!finance && (
          <div role="tablist" aria-label="Sign-in method" onKeyDown={onTabListKeyDown} className="vms-seg mt-6 grid grid-cols-2">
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
                tabIndex={method === key ? 0 : -1}
                onClick={() => {
                  setMethod(key);
                  setError(null);
                }}
                className="h-10 justify-center"
              >
                <Icon className="size-4" aria-hidden />
                {label}
              </button>
            ))}
          </div>
          )}
          {finance || method === "email" ? (
            <EmailForm onDone={finish} onError={setError} />
          ) : (
            <PhoneForm onSent={(phone) => setStep({ kind: "otp-code", phone })} onError={setError} />
          )}
        </>
      )}
      {step.kind === "mfa" && <MfaForm mfaToken={step.mfaToken} onDone={finish} onError={setError} onBack={() => setStep({ kind: "credentials" })} />}
      {step.kind === "otp-code" && <OtpForm phone={step.phone} onDone={finish} onError={setError} onBack={() => setStep({ kind: "credentials" })} />}
      {step.kind === "credentials" && (
        <p className="mt-6 border-t border-border pt-5 text-center text-sm text-ink-3">
          {finance ? (
            <>
              Not in finance?{" "}
              <Link href="/login" className="font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">
                Main sign-in
              </Link>
            </>
          ) : (
            <>
              Accounts team?{" "}
              <Link href="/finance-login" className="font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">
                Finance sign-in
              </Link>
            </>
          )}
        </p>
      )}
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
    <form method="post" onSubmit={submit} className="mt-6 grid gap-4" noValidate>
      <Field label="Work email" error={form.formState.errors.email?.message}>
        {(id, d) => <TextInput id={id} aria-describedby={d} type="email" autoComplete="username" autoFocus aria-invalid={!!form.formState.errors.email} {...form.register("email")} />}
      </Field>
      <Field label="Password" error={form.formState.errors.password?.message}>
        {(id, d) => <PasswordInput id={id} aria-describedby={d} autoComplete="current-password" aria-invalid={!!form.formState.errors.password} {...form.register("password")} />}
      </Field>
      <div className="-mt-1 text-right">
        <Link href="/forgot-password" className="text-sm font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">
          Forgot password?
        </Link>
      </div>
      <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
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
    <form method="post" onSubmit={submit} className="mt-6 grid gap-4" noValidate>
      <Field label="Mobile number" hint="Include the country code, e.g. +91 98765 43210." error={form.formState.errors.phone?.message}>
        {(id, d) => <TextInput id={id} aria-describedby={d} type="tel" inputMode="tel" autoComplete="tel" autoFocus {...form.register("phone", { setValueAs: (v: string) => v.replace(/[\s-]/g, "") })} />}
      </Field>
      <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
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
    <form method="post"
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
            className="num h-12 text-center text-lg tracking-[0.35em]"
          />
        )}
      </Field>
      <Button type="submit" size="lg" disabled={busy || code.trim().length < 6}>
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
