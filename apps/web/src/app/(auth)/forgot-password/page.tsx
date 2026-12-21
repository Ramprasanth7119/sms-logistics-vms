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
        <span className="grid size-12 place-items-center rounded-full bg-surface-inset text-ink-3">
          <MailCheck className="size-6" aria-hidden />
        </span>
        <h1 className="mt-5 text-[1.75rem] leading-[1.15] font-medium tracking-[-0.01em]">Check your email</h1>
        <p className="mt-2 text-sm text-ink-3">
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
      <h1 className="text-[1.75rem] leading-[1.15] font-medium tracking-[-0.01em]">Reset your password</h1>
      <p className="mt-1.5 text-sm text-ink-3">Enter your work email and we will send you a reset link.</p>
      {error && (
        <div role="alert" className="tone-critical mt-6 rounded-md px-4 py-3 text-sm">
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
        <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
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
