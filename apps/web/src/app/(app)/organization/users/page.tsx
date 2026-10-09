"use client";

import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateUserRequest, Page, RoleItem, UserListItem, VendorSummary } from "@vms/contracts";
import type { ScopeType } from "@vms/permissions";
import { formatDistanceToNow } from "date-fns";
import { Link2, Loader2, MailPlus, Pencil, Search, ShieldCheck, UserPlus, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError, errorMessage } from "@/lib/api/client";
import { useCan, useSession } from "@/lib/auth/session";
import { cn } from "@/lib/utils";

const SCOPE_LABEL: Record<ScopeType, string> = { tenant: "Whole organization", vendor: "Selected vendors", self: "Own records (driver)" };

function StatusBadge({ status }: { status: UserListItem["status"] }) {
  const map = {
    active: { label: "Active", cls: "bg-status-good/12 text-status-good" },
    invited: { label: "Invited", cls: "bg-status-warning/15 text-status-warning" },
    disabled: { label: "Disabled", cls: "bg-muted text-muted-foreground" },
  }[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium", map.cls)}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {map.label}
    </span>
  );
}

function useRolesAndVendors() {
  const roles = useQuery({ queryKey: ["roles"], queryFn: () => api<RoleItem[]>("/roles") });
  const vendors = useQuery({ queryKey: ["vendors", "all"], queryFn: () => api<Page<VendorSummary>>("/vendors", { query: { limit: 200 } }) });
  return { roles: roles.data ?? [], vendors: vendors.data?.items ?? [] };
}

interface AccessFormValue {
  roleKey: string;
  scopeType: ScopeType;
  vendorIds: string[];
}

function AccessFields({ value, onChange, errors }: { value: AccessFormValue; onChange: (v: AccessFormValue) => void; errors: Record<string, string> }) {
  const { roles, vendors } = useRolesAndVendors();
  const actorScope = useSession((s) => s.me?.membership?.scopeType);
  const assignable = roles.filter((r) => r.assignable);
  const role = roles.find((r) => r.key === value.roleKey);
  const scopes = (role?.allowedScopes ?? []).filter((s) => actorScope === "tenant" || s !== "tenant");

  return (
    <>
      <Field label="Role" error={errors.roleKey} hint={role?.description}>
        {(id, d) => (
          <NativeSelect
            id={id}
            aria-describedby={d}
            value={value.roleKey}
            onChange={(e) => {
              const next = roles.find((r) => r.key === e.target.value);
              const scope = (next?.allowedScopes ?? []).filter((s) => actorScope === "tenant" || s !== "tenant")[0] ?? "tenant";
              onChange({ roleKey: e.target.value, scopeType: scope, vendorIds: scope === "tenant" ? [] : value.vendorIds });
            }}
          >
            <option value="" disabled>
              Choose a role
            </option>
            {assignable.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      {scopes.length > 1 && (
        <Field label="Access to" error={errors.scopeType}>
          {(id) => (
            <NativeSelect
              id={id}
              value={value.scopeType}
              onChange={(e) => {
                const scopeType = e.target.value as ScopeType;
                onChange({ ...value, scopeType, vendorIds: scopeType === "tenant" ? [] : value.vendorIds });
              }}
            >
              {scopes.map((s) => (
                <option key={s} value={s}>
                  {SCOPE_LABEL[s]}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      )}
      {value.scopeType !== "tenant" && (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">{value.scopeType === "self" ? "Driver's vendor" : "Vendors"}</legend>
          <div className="grid max-h-44 gap-1 overflow-y-auto rounded-lg border border-border p-2">
            {vendors.map((v) => {
              const checked = value.vendorIds.includes(v.id);
              return (
                <label key={v.id} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                  <input
                    type={value.scopeType === "self" ? "radio" : "checkbox"}
                    name="vendor"
                    className="size-4 accent-[var(--primary)]"
                    checked={checked}
                    onChange={() =>
                      onChange({
                        ...value,
                        vendorIds: value.scopeType === "self" ? [v.id] : checked ? value.vendorIds.filter((x) => x !== v.id) : [...value.vendorIds, v.id],
                      })
                    }
                  />
                  <span className="flex-1">{v.name}</span>
                  <span className="text-xs text-muted-foreground">{v.code}</span>
                </label>
              );
            })}
          </div>
          {errors.vendorIds && (
            <p role="alert" className="text-xs text-status-critical">
              {errors.vendorIds}
            </p>
          )}
        </fieldset>
      )}
    </>
  );
}

function InviteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [access, setAccess] = useState<AccessFormValue>({ roleKey: "", scopeType: "tenant", vendorIds: [] });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const reset = () => {
    setName("");
    setEmail("");
    setPhone("");
    setAccess({ roleKey: "", scopeType: "tenant", vendorIds: [] });
    setErrors({});
  };
  const mutation = useMutation({
    mutationFn: (body: CreateUserRequest) => api<UserListItem>("/users", { method: "POST", body, idempotencyKey: crypto.randomUUID() }),
    onSuccess: (user) => {
      void qc.invalidateQueries({ queryKey: ["users"] });
      void qc.invalidateQueries({ queryKey: ["overview"] });
      toast.success(user.status === "invited" ? `Invitation sent to ${user.email}` : `${user.name} can now sign in`);
      reset();
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "validation_failed") setErrors(err.fieldErrors());
      else setErrors({ form: errorMessage(err) });
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a user</DialogTitle>
          <DialogDescription>People with an email receive an invitation to set a password. Drivers added with only a phone number sign in with a one-time code.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setErrors({});
            mutation.mutate({
              name: name.trim(),
              ...(email.trim() ? { email: email.trim() } : {}),
              ...(phone.trim() ? { phone: phone.replace(/[\s-]/g, "") } : {}),
              roleKey: access.roleKey as CreateUserRequest["roleKey"],
              scopeType: access.scopeType,
              vendorIds: access.vendorIds,
            });
          }}
        >
          {errors.form && (
            <p role="alert" className="rounded-lg bg-destructive/8 px-3 py-2 text-sm text-status-critical">
              {errors.form}
            </p>
          )}
          <Field label="Full name" error={errors.name}>
            {(id, d) => <TextInput id={id} aria-describedby={d} value={name} onChange={(e) => setName(e.target.value)} autoFocus />}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Email" error={errors.email}>
              {(id, d) => <TextInput id={id} aria-describedby={d} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
            </Field>
            <Field label="Mobile (optional)" error={errors.phone} hint="+91…">
              {(id, d) => <TextInput id={id} aria-describedby={d} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
            </Field>
          </div>
          <AccessFields value={access} onChange={setAccess} errors={errors} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending || !name.trim() || !access.roleKey}>
              {mutation.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Add user
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ user, onClose }: { user: UserListItem; onClose: () => void }) {
  const qc = useQueryClient();
  const [access, setAccess] = useState<AccessFormValue>({ roleKey: user.role.key, scopeType: user.scopeType, vendorIds: user.vendors.map((v) => v.id) });
  const [status, setStatus] = useState<"active" | "disabled" | "invited">(user.status);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const mutation = useMutation({
    mutationFn: () => {
      const changedAccess =
        access.roleKey !== user.role.key ||
        access.scopeType !== user.scopeType ||
        access.vendorIds.slice().sort().join() !== user.vendors.map((v) => v.id).sort().join();
      return api<UserListItem>(`/users/${user.membershipId}`, {
        method: "PATCH",
        body: {
          version: user.version,
          ...(changedAccess ? { roleKey: access.roleKey, scopeType: access.scopeType, vendorIds: access.vendorIds } : {}),
          ...(status !== user.status && status !== "invited" ? { status } : {}),
        },
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["users"] });
      toast.success("Access updated");
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "version_conflict") {
        void qc.invalidateQueries({ queryKey: ["users"] });
        setErrors({ form: "Someone else changed this user. The list has been refreshed — reopen to try again." });
      } else if (err instanceof ApiError && err.code === "validation_failed") setErrors(err.fieldErrors());
      else setErrors({ form: errorMessage(err) });
    },
  });
  const resend = useMutation({
    mutationFn: () => api(`/users/${user.membershipId}/resend-invite`, { method: "POST" }),
    onSuccess: () => toast.success(`Invitation resent to ${user.email}`),
    onError: (err) => toast.error(errorMessage(err)),
  });
  // When email is not set up: a one-time set-password link to send the person (WhatsApp, etc.).
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const link = useMutation({
    mutationFn: () => api<{ url: string; expiresAt: string }>(`/users/${user.membershipId}/invite-link`, { method: "POST" }),
    onSuccess: (r) => {
      setInviteUrl(r.url);
      void navigator.clipboard?.writeText(r.url).then(
        () => toast.success("Set-password link copied. Send it to the person; it works once, for 7 days."),
        () => undefined,
      );
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{user.name}</DialogTitle>
          <DialogDescription>{user.email ?? user.phone}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setErrors({});
            mutation.mutate();
          }}
        >
          {errors.form && (
            <p role="alert" className="rounded-lg bg-destructive/8 px-3 py-2 text-sm text-status-critical">
              {errors.form}
            </p>
          )}
          <AccessFields value={access} onChange={setAccess} errors={errors} />
          {inviteUrl && (
            <div className="grid gap-1 rounded-lg border border-border p-3 text-xs">
              <span className="font-medium">Set-password link (one-time, 7 days)</span>
              <input readOnly value={inviteUrl} onFocus={(e) => e.target.select()} className="w-full truncate rounded border border-input bg-muted px-2 py-1 font-mono" aria-label="Set-password link" />
            </div>
          )}
          {user.status !== "invited" && (
            <Field label="Status">
              {(id) => (
                <NativeSelect id={id} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
                  <option value="active">Active — can sign in</option>
                  <option value="disabled">Disabled — access removed immediately</option>
                </NativeSelect>
              )}
            </Field>
          )}
          <DialogFooter className="sm:justify-between">
            {user.status === "invited" ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => resend.mutate()} disabled={resend.isPending}>
                  <MailPlus aria-hidden /> Resend invitation
                </Button>
                <Button type="button" variant="outline" onClick={() => link.mutate()} disabled={link.isPending}>
                  <Link2 aria-hidden /> Copy set-password link
                </Button>
              </div>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={mutation.isPending}>
                {mutation.isPending && <Loader2 className="animate-spin" aria-hidden />}
                Save changes
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function UsersPage() {
  const can = useCan();
  const myMembership = useSession((s) => s.me?.membership?.id);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [editing, setEditing] = useState<UserListItem | null>(null);

  const query = useInfiniteQuery({
    queryKey: ["users", search, status],
    queryFn: ({ pageParam }) => api<Page<UserListItem>>("/users", { query: { search, status, limit: 50, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const users = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const canManage = can("user.manage");

  return (
    <>
      <PageHeader
        title="Users & access"
        description="Who can sign in, what they can do, and which vendors they can see."
        actions={
          canManage && (
            <Button onClick={() => setInviteOpen(true)} className="vms-shine">
              <UserPlus aria-hidden /> Add user
            </Button>
          )
        }
      />

      <Panel bodyClassName="p-0">
        <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <TextInput
              aria-label="Search users"
              placeholder="Search by name, email or phone"
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <NativeSelect aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="sm:w-44">
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="invited">Invited</option>
            <option value="disabled">Disabled</option>
          </NativeSelect>
        </div>

        {query.isLoading ? (
          <div className="grid gap-2 p-4">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : users.length === 0 ? (
          <EmptyState icon={Users} title="No users found" text={search || status ? "Try a different search or filter." : "Add the first user to your organization."} />
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">User</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Role</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Access</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Last sign-in</th>
                    <th scope="col" className="px-4 py-2"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {users.map((u) => (
                    <tr key={u.membershipId} className="hover:bg-muted/40">
                      <td className="px-4 py-2.5">
                        <p className="flex items-center gap-1.5 font-medium">
                          {u.name}
                          {u.mfaEnabled && <ShieldCheck className="size-3.5 text-status-good" aria-label="Two-factor enabled" />}
                        </p>
                        <p className="text-xs text-muted-foreground">{u.email ?? u.phone}</p>
                      </td>
                      <td className="px-3 py-3">{u.role.name}</td>
                      <td className="px-3 py-3 text-muted-foreground">
                        {u.scopeType === "tenant" ? "Whole organization" : u.vendors.map((v) => v.name).join(", ")}
                      </td>
                      <td className="px-3 py-3"><StatusBadge status={u.status} /></td>
                      <td className="px-3 py-3 text-muted-foreground">
                        {u.lastLoginAt ? formatDistanceToNow(new Date(u.lastLoginAt), { addSuffix: true }) : "Never"}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {canManage && u.membershipId !== myMembership && (
                          <Button variant="ghost" size="sm" onClick={() => setEditing(u)} aria-label={`Edit ${u.name}`}>
                            <Pencil aria-hidden /> Edit
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="divide-y divide-border md:hidden">
              {users.map((u) => (
                <li key={u.membershipId} className="flex items-start gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{u.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{u.email ?? u.phone}</p>
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {u.role.name} · {u.scopeType === "tenant" ? "Whole organization" : u.vendors.map((v) => v.name).join(", ")}
                    </p>
                    <div className="mt-2"><StatusBadge status={u.status} /></div>
                  </div>
                  {canManage && u.membershipId !== myMembership && (
                    <Button variant="outline" size="sm" onClick={() => setEditing(u)}>Edit</Button>
                  )}
                </li>
              ))}
            </ul>
            {query.hasNextPage && (
              <div className="border-t border-border p-3 text-center">
                <Button variant="ghost" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
                  {query.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />}
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Panel>

      {canManage && <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} />}
      {editing && <EditDialog user={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
