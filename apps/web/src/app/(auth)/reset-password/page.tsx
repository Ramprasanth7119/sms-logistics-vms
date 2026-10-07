"use client";

import { PASSWORD_MIN_LENGTH, password as passwordSchema } from "@vms/contracts";
import { CheckCircle2, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Field, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { api, ApiError, errorMessage } from "@/lib/api/client";

function ResetPasswordScreen() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const invite = params.get("invite") === "1";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<{ password?: string; confirm?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  if (!token) {
    return (
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Link not valid</h2>
        <p className="mt-2 text-sm text-muted-foreground">This link is incomplete. Request a new one from the sign-in page.</p>
        <Button variant="outline" className="mt-6 w-full" nativeButton={false} render={<Link href="/forgot-password" />}>
          Request a new link
        </Button>
      </div>
    );
  }

  if (done) {
    return (
      <div>
        <span className="grid size-12 place-items-center rounded-xl bg-brand-soft text-primary">
          <CheckCircle2 className="size-6" aria-hidden />
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight">{invite ? "Your account is ready" : "Password updated"}</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {invite ? "Sign in with your email and the password you just set." : "For your security, you have been signed out of all devices."}
        </p>
        <Button className="mt-8 w-full" size="lg" nativeButton={false} render={<Link href="/login" />}>
          Continue to sign in
        </Button>
      </div>
    );
  }

  return (
    <div>
      <h2 className="text-2xl font-semibold tracking-tight">{invite ? "Set your password" : "Choose a new password"}</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Use at least {PASSWORD_MIN_LENGTH} characters. A short phrase of unrelated words works well.
      </p>
      {errors.form && (
        <div role="alert" className="mt-6 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2.5 text-sm text-status-critical">
          {errors.form}
        </div>
      )}
      <form
        className="mt-6 grid gap-4"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          const parsed = passwordSchema.safeParse(password);
          const next: typeof errors = {};
          if (!parsed.success) next.password = parsed.error.issues[0]?.message;
          if (password !== confirm) next.confirm = "The passwords do not match";
          setErrors(next);
          if (Object.keys(next).length) return;
          setBusy(true);
          try {
            await api("/auth/password/reset", { method: "POST", body: { token, newPassword: password }, noRetry: true });
            setDone(true);
          } catch (err) {
            if (err instanceof ApiError && err.code === "token_invalid") {
              setErrors({ form: "This link has expired or was already used. Request a new one." });
            } else if (err instanceof ApiError && err.code === "validation_failed") {
              setErrors({ password: err.fieldErrors().newPassword ?? err.message });
            } else {
              setErrors({ form: errorMessage(err) });
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="New password" error={errors.password}>
          {(id, d) => (
            <TextInput id={id} aria-describedby={d} type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          )}
        </Field>
        <Field label="Confirm password" error={errors.confirm}>
          {(id, d) => <TextInput id={id} aria-describedby={d} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
        </Field>
        <Button type="submit" size="lg" className="h-10" disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          {invite ? "Activate account" : "Update password"}
        </Button>
      </form>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPasswordScreen />
    </Suspense>
  );
}
