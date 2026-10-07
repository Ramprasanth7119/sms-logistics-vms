"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { forgotPasswordRequest } from "@vms/contracts";
import { ArrowLeft, Loader2, MailCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { Field, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";

export default function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<z.input<typeof forgotPasswordRequest>>({ resolver: zodResolver(forgotPasswordRequest) });

  if (sentTo) {
    return (
      <div>
        <span className="grid size-12 place-items-center rounded-xl bg-brand-soft text-primary">
          <MailCheck className="size-6" aria-hidden />
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight">Check your email</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          If an account exists for <span className="font-medium text-foreground">{sentTo}</span>, we have sent a link to reset the password.
          The link is valid for 30 minutes.
        </p>
        <Button variant="outline" className="mt-8 w-full" nativeButton={false} render={<Link href="/login" />}>
          <ArrowLeft aria-hidden /> Back to sign in
        </Button>
      </div>
    );
  }

  return (
    <div>
      <h2 className="text-2xl font-semibold tracking-tight">Reset your password</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">Enter your work email and we will send you a reset link.</p>
      {error && (
        <div role="alert" className="mt-6 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2.5 text-sm text-status-critical">
          {error}
        </div>
      )}
      <form
        className="mt-6 grid gap-4"
        noValidate
        onSubmit={form.handleSubmit(async (values) => {
          setError(null);
          try {
            await api("/auth/password/forgot", { method: "POST", body: values, noRetry: true });
            setSentTo(values.email);
          } catch (err) {
            setError(errorMessage(err));
          }
        })}
      >
        <Field label="Work email" error={form.formState.errors.email?.message}>
          {(id, d) => <TextInput id={id} aria-describedby={d} type="email" autoComplete="email" autoFocus {...form.register("email")} />}
        </Field>
        <Button type="submit" size="lg" className="h-10" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting && <Loader2 className="animate-spin" aria-hidden />}
          Send reset link
        </Button>
        <Button variant="ghost" nativeButton={false} render={<Link href="/login" />}>
          <ArrowLeft aria-hidden /> Back to sign in
        </Button>
      </form>
    </div>
  );
}
