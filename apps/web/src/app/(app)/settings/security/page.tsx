"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { password as passwordSchema, type SessionItem, type TotpConfirmResponse, type TotpSetupResponse } from "@vms/contracts";
import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, CheckCircle2, Copy, Download, KeyRound, Laptop, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader, Panel } from "@/components/common/page";
import { Field, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { api, ApiError, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useSession } from "@/lib/auth/session";

function TwoFactor() {
  const me = useSession((s) => s.me)!;
  const reloadMe = useSession((s) => s.reloadMe);
  const [setup, setSetup] = useState<(TotpSetupResponse & { qr: string }) | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [showDisable, setShowDisable] = useState(false);

  const start = useMutation({
    mutationFn: () => api<TotpSetupResponse>("/auth/mfa/totp/setup", { method: "POST" }),
    onSuccess: async (data) => setSetup({ ...data, qr: await QRCode.toDataURL(data.otpauthUrl, { margin: 1, width: 200 }) }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const confirm = useMutation({
    mutationFn: () => api<TotpConfirmResponse>("/auth/mfa/totp/confirm", { method: "POST", body: { code: code.trim() } }),
    onSuccess: async (data) => {
      setRecovery(data.recoveryCodes);
      setSetup(null);
      setCode("");
      await reloadMe();
      toast.success("Two-factor authentication is on");
    },
    onError: (err) => toast.error(err instanceof ApiError && err.code === "mfa_invalid" ? "That code is not valid. Try the current code." : errorMessage(err)),
  });
  const disable = useMutation({
    mutationFn: () => api("/auth/mfa/totp/disable", { method: "POST", body: { password: disablePassword, code: disableCode.trim() } }),
    onSuccess: async () => {
      setShowDisable(false);
      setDisablePassword("");
      setDisableCode("");
      await reloadMe();
      toast.success("Two-factor authentication is off");
    },
    onError: (err) =>
      toast.error(
        err instanceof ApiError && err.code === "validation_failed"
          ? "The password is incorrect."
          : err instanceof ApiError && err.code === "mfa_invalid"
            ? "That code is not valid. Try the current code."
            : errorMessage(err),
      ),
  });

  if (recovery) {
    const text = recovery.join("\n");
    return (
      <div className="grid gap-4">
        <div className="tone-warning flex gap-3 rounded-[20px] p-4 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            <span className="font-medium">Save these recovery codes now.</span> Each works once if you lose your phone. They will not be shown again.
          </p>
        </div>
        <ul className="grid grid-cols-2 gap-2 rounded-[20px] bg-surface-inset p-4 font-mono text-sm sm:grid-cols-5">
          {recovery.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void navigator.clipboard.writeText(text).then(() => toast.success("Copied"))}>
            <Copy aria-hidden /> Copy
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([`VMS recovery codes for ${me.user.email ?? me.user.phone}\n\n${text}\n`], { type: "text/plain" }));
              const a = Object.assign(document.createElement("a"), { href: url, download: "vms-recovery-codes.txt" });
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Download aria-hidden /> Download
          </Button>
          <Button onClick={() => setRecovery(null)}>I have saved them</Button>
        </div>
      </div>
    );
  }

  if (setup) {
    return (
      <div className="grid gap-5 sm:grid-cols-[200px_1fr]">
        {/* eslint-disable-next-line @next/next/no-img-element -- data URL generated locally */}
        <img src={setup.qr} alt="QR code for your authenticator app" width={200} height={200} className="rounded-[20px] bg-white p-3" />
        <div className="grid content-start gap-3 text-sm">
          <ol className="grid list-decimal gap-1.5 pl-5 text-ink-3">
            <li>Open an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password…).</li>
            <li>Scan the QR code, or enter this key manually:</li>
          </ol>
          <code className="rounded-md bg-surface-inset px-4 py-3 font-mono text-xs break-all select-all">{setup.secret}</code>
          <form method="post"
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              confirm.mutate();
            }}
          >
            <Field label="Enter the 6-digit code" className="w-44">
              {(id) => <TextInput id={id} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus />}
            </Field>
            <Button type="submit" disabled={code.trim().length !== 6 || confirm.isPending}>
              {confirm.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Turn on
            </Button>
            <Button type="button" variant="ghost" onClick={() => setSetup(null)}>
              Cancel
            </Button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        {me.user.mfaEnabled ? (
          <CheckCircle2 className="size-5 text-status-good" aria-hidden />
        ) : (
          <AlertTriangle className="size-5 text-status-warning" aria-hidden />
        )}
        <div>
          <p className="font-medium">{me.user.mfaEnabled ? "On — authenticator app" : "Off"}</p>
          <p className="text-sm text-ink-3">
            {me.user.mfaEnabled ? "You will be asked for a code each time you sign in." : "Protect your account with a code from your phone."}
          </p>
        </div>
      </div>
      {me.user.mfaEnabled ? (
        showDisable ? (
          <form method="post"
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              disable.mutate();
            }}
          >
            <Field label="Confirm with your password" className="w-56">
              {(id) => <TextInput id={id} type="password" autoComplete="current-password" value={disablePassword} onChange={(e) => setDisablePassword(e.target.value)} autoFocus />}
            </Field>
            <Field label="Current 6-digit code" className="w-44">
              {(id) => <TextInput id={id} value={disableCode} onChange={(e) => setDisableCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={20} />}
            </Field>
            <Button type="submit" variant="destructive" disabled={!disablePassword || disableCode.trim().length < 6 || disable.isPending}>
              Turn off
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShowDisable(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          me.mfaSetupRequired === false &&
          !["tenant_admin", "finance_manager"].includes(me.membership?.roleKey ?? "") && (
            <Button variant="outline" onClick={() => setShowDisable(true)}>
              Turn off
            </Button>
          )
        )
      ) : (
        <Button onClick={() => start.mutate()} disabled={start.isPending}>
          {start.isPending && <Loader2 className="animate-spin" aria-hidden />}
          <ShieldCheck aria-hidden /> Set up
        </Button>
      )}
    </div>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const me = useSession((s) => s.me)!;
  const mutation = useMutation({
    mutationFn: () => api("/auth/password/change", { method: "POST", body: { currentPassword: current, newPassword: next } }),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      toast.success("Password changed. Other devices were signed out.");
    },
    onError: (err) => setErrors(err instanceof ApiError && err.code === "validation_failed" ? err.fieldErrors() : { form: errorMessage(err) }),
  });
  if (!me.user.email) return <p className="text-sm text-ink-3">You sign in with a one-time code sent to your phone, so there is no password to manage.</p>;
  return (
    <form method="post"
      className="grid max-w-md gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const parsed = passwordSchema.safeParse(next);
        if (!parsed.success) return setErrors({ newPassword: parsed.error.issues[0]!.message });
        setErrors({});
        mutation.mutate();
      }}
    >
      {errors.form && (
        <p role="alert" className="text-sm text-status-critical">
          {errors.form}
        </p>
      )}
      <Field label="Current password" error={errors.currentPassword}>
        {(id, d) => <TextInput id={id} aria-describedby={d} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
      </Field>
      <Field label="New password" error={errors.newPassword} hint="At least 10 characters.">
        {(id, d) => <TextInput id={id} aria-describedby={d} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
      </Field>
      <div>
        <Button type="submit" disabled={!current || !next || mutation.isPending}>
          {mutation.isPending && <Loader2 className="animate-spin" aria-hidden />}
          Change password
        </Button>
      </div>
    </form>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const sessions = useQuery({ queryKey: [tenant, "sessions"], queryFn: () => api<SessionItem[]>("/auth/sessions") });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "sessions"] });
      toast.success("Device signed out");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <ul className="divide-y divide-border">
      {sessions.data?.map((s) => {
        const Icon = /Android|iOS|app/i.test(s.deviceLabel ?? "") ? Smartphone : Laptop;
        return (
          <li key={s.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-inset text-ink-3">
              <Icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium">
                {s.deviceLabel ?? "Unknown device"}
                {s.current && <span className="tone-ink ml-2 inline-flex h-[22px] items-center rounded-full px-2.5 text-xs font-semibold">This device</span>}
              </p>
              <p className="text-xs text-ink-3">
                Active {formatDistanceToNow(new Date(s.lastSeenAt), { addSuffix: true })}
                {s.ip ? ` · ${s.ip}` : ""}
              </p>
            </div>
            {!s.current && (
              <Button variant="outline" size="sm" onClick={() => revoke.mutate(s.id)} disabled={revoke.isPending}>
                Sign out
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function SecurityPage() {
  const me = useSession((s) => s.me)!;
  const mustSetup = me.mfaSetupRequired;
  return (
    <>
      <PageHeader title="Security" description="Two-factor authentication, password and signed-in devices." />
      {mustSetup && (
        <div role="status" className="tone-info mb-3 flex gap-3 rounded-[24px] p-5 text-sm">
          <KeyRound className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p>
            <span className="font-semibold">Two-factor authentication is required for your role.</span> Set it up below to continue to the rest of VMS.
          </p>
        </div>
      )}
      <div className="grid gap-4">
        <Panel title="Two-factor authentication" description="Authenticator app (TOTP) with single-use recovery codes.">
          <TwoFactor />
        </Panel>
        <Panel title="Password">
          <ChangePassword />
        </Panel>
        <Panel title="Signed-in devices" description="Sign out of a device you no longer use. It is signed out immediately.">
          <Sessions />
        </Panel>
      </div>
    </>
  );
}
