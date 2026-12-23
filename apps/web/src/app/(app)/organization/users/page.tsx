"use client";

import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateUserRequest, Page, RoleItem, UserListItem, VendorSummary } from "@vms/contracts";
import type { FeatureKey, ScopeType } from "@vms/permissions";
import { formatDistanceToNow } from "date-fns";
import { Link2, Loader2, MailPlus, Pencil, Plus, Search, ShieldCheck, UserPlus, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { EmptyState, PageHeader, Panel, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { Field, FormError, NativeSelect, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError, errorMessage } from "@/lib/api/client";
import { useClientOptions, useTenantKey } from "@/lib/api/queries";
import { findClient, sameName } from "@/lib/clients";
import { useCan, useSession } from "@/lib/auth/session";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { useSearchTerm } from "@/lib/use-debounced";
import { QueryError } from "@/components/common/query-error";
import { StatusPill, USER_STATUS } from "@/components/common/status";
import { FeatureTag, FeatureTicks } from "@/components/users/feature-ticks";

const SCOPE_LABEL: Record<ScopeType, string> = { tenant: "Whole organization", vendor: "Selected truck owners", self: "Own records (driver)", customer: "Selected customers (client login)", desk: "Selected clients (trip desk)" };
const hasClients = (scope: ScopeType) => scope === "customer" || scope === "desk";
const noVendors = (scope: ScopeType) => scope === "tenant" || hasClients(scope);
const accessText = (u: UserListItem) => (u.scopeType === "tenant" ? "Whole organization" : hasClients(u.scopeType) ? u.customers.map((c) => c.name).join(", ") : u.vendors.map((v) => v.name).join(", "));

function useRolesAndVendors() {
  const tenant = useTenantKey();
  const roles = useQuery({ queryKey: [tenant, "roles"], queryFn: () => api<RoleItem[]>("/roles") });
  const can = useCan();
  const vendors = useQuery({ queryKey: [tenant, "vendors", "all"], enabled: can("vendor.read"), queryFn: () => api<Page<VendorSummary>>("/vendors", { query: { limit: 200 } }) });
  const customers = useQuery({ queryKey: [tenant, "customers", "all"], enabled: can("customer.read"), queryFn: () => api<Page<{ id: string; name: string; code: string }>>("/customers", { query: { limit: 200 } }) });
  return { roles: roles.data ?? [], vendors: vendors.data?.items ?? [], customers: customers.data?.items ?? [] };
}

interface AccessFormValue {
  roleKey: string;
  scopeType: ScopeType;
  vendorIds: string[];
  customerIds: string[];
  /** 3PL clients typed by hand; they are added when the login is saved. */
  newClients: string[];
  /** Typed but not added yet: saved too, so it is never lost silently. */
  newClient: string;
  /** Ticked features; null means everything the role allows. */
  features: FeatureKey[] | null;
}

const typedClients = (v: AccessFormValue) => (v.scopeType === "desk" ? [...v.newClients, ...(v.newClient.trim() ? [v.newClient.trim()] : [])] : []);

function AccessFields({ value, onChange, errors }: { value: AccessFormValue; onChange: (v: AccessFormValue) => void; errors: Record<string, string> }) {
  const { roles, vendors, customers } = useRolesAndVendors();
  const clientIds = new Set((useClientOptions().data ?? []).map((c) => c.id));
  const desk = value.scopeType === "desk";
  const shown = customers.filter((c) => clientIds.has(c.id) || value.customerIds.includes(c.id));
  const mainRows = desk ? customers.filter((c) => clientIds.has(c.id)) : shown;
  const externalRows = desk ? customers.filter((c) => !clientIds.has(c.id)) : [];
  const addClient = () => {
    const name = value.newClient.trim();
    if (!name) return;
    // A name that is already in the list is ticked instead of added twice.
    const known = findClient(customers, name);
    if (known) onChange({ ...value, newClient: "", customerIds: [...new Set([...value.customerIds, known.id])] });
    else onChange({ ...value, newClient: "", newClients: value.newClients.some((n) => sameName(n) === sameName(name)) ? value.newClients : [...value.newClients, name] });
  };
  const clientRow = (c: { id: string; name: string; code: string }) => {
    const checked = value.customerIds.includes(c.id);
    return (
      <label key={c.id} className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-sm hover:bg-surface-sunken">
        <input
          type="checkbox"
          name="customer"
          className="size-4 accent-primary"
          checked={checked}
          onChange={() => onChange({ ...value, customerIds: checked ? value.customerIds.filter((x) => x !== c.id) : [...value.customerIds, c.id] })}
        />
        <span className="min-w-0 flex-1 break-words">{c.name}</span>
        <span className="text-xs text-ink-3">{c.code}</span>
      </label>
    );
  };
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
              onChange({ ...value, roleKey: e.target.value, features: null, scopeType: scope, vendorIds: noVendors(scope) ? [] : value.vendorIds, customerIds: hasClients(scope) ? value.customerIds : [] });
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
                onChange({ ...value, scopeType, vendorIds: noVendors(scopeType) ? [] : value.vendorIds, customerIds: hasClients(scopeType) ? value.customerIds : [] });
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
      {hasClients(value.scopeType) && (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">Clients</legend>
          <div className="grid max-h-56 gap-1 overflow-y-auto rounded-xl bg-surface-inset p-2">
            {mainRows.map(clientRow)}
            {desk && externalRows.length + value.newClients.length > 0 && <p className="px-3 pt-2 text-xs font-medium text-ink-3">3PL (external)</p>}
            {externalRows.map(clientRow)}
            {desk &&
              value.newClients.map((name) => (
                <label key={name} className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-sm hover:bg-surface-sunken">
                  <input type="checkbox" className="size-4 accent-primary" checked onChange={() => onChange({ ...value, newClients: value.newClients.filter((n) => n !== name) })} />
                  <span className="min-w-0 flex-1 break-words">{name}</span>
                  <span className="text-xs text-ink-3">New</span>
                </label>
              ))}
          </div>
          <p className="text-xs text-ink-3">A sub-customer (such as Apollo DC under Apollo) is seen automatically by its parent&apos;s login.</p>
          {desk && (
            <Field label="Add a 3PL client" error={errors.newClients ?? Object.entries(errors).find(([k]) => k.startsWith("newClients."))?.[1]} hint="Not in the list? Type the name and click Add.">
              {(id, d) => (
                <div className="flex gap-2">
                  <TextInput
                    id={id}
                    aria-describedby={d}
                    className="min-w-0 flex-1"
                    maxLength={160}
                    value={value.newClient}
                    onChange={(e) => onChange({ ...value, newClient: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      addClient();
                    }}
                  />
                  <Button type="button" variant="outline" onClick={addClient} disabled={!value.newClient.trim()}>
                    <Plus aria-hidden /> Add
                  </Button>
                </div>
              )}
            </Field>
          )}
          {errors.customerIds && (
            <p role="alert" className="text-xs text-status-critical">
              {errors.customerIds}
            </p>
          )}
        </fieldset>
      )}
      {!noVendors(value.scopeType) && (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">{value.scopeType === "self" ? "Driver's truck owner" : "Truck owners"}</legend>
          <div className="grid max-h-44 gap-1 overflow-y-auto rounded-xl bg-surface-inset p-2">
            {vendors.map((v) => {
              const checked = value.vendorIds.includes(v.id);
              return (
                <label key={v.id} className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-sm hover:bg-surface-sunken">
                  <input
                    type={value.scopeType === "self" ? "radio" : "checkbox"}
                    name="vendor"
                    className="size-4 accent-primary"
                    checked={checked}
                    onChange={() =>
                      onChange({
                        ...value,
                        vendorIds: value.scopeType === "self" ? [v.id] : checked ? value.vendorIds.filter((x) => x !== v.id) : [...value.vendorIds, v.id],
                      })
                    }
                  />
                  <span className="flex-1">{v.name}</span>
                  <span className="text-xs text-ink-3">{v.code}</span>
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
      {role && <FeatureTicks role={role} value={value.features} onChange={(features) => onChange({ ...value, features })} error={errors.features} />}
    </>
  );
}

function InviteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [access, setAccess] = useState<AccessFormValue>({ roleKey: "", scopeType: "tenant", vendorIds: [], customerIds: [], newClients: [], newClient: "", features: null });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const reset = () => {
    setName("");
    setEmail("");
    setPhone("");
    setAccess({ roleKey: "", scopeType: "tenant", vendorIds: [], customerIds: [], newClients: [], newClient: "", features: null });
    setErrors({});
  };
  const attempt = useAttemptKey();
  const mutation = useMutation({
    mutationFn: (body: CreateUserRequest) => api<UserListItem>("/users", { method: "POST", body, idempotencyKey: attempt.get() }),
    onSuccess: (user) => {
      attempt.settle();
      void qc.invalidateQueries({ queryKey: [tenant, "users"] });
      void qc.invalidateQueries({ queryKey: [tenant, "customers"] });
      toast.success(user.status === "invited" ? `Invitation sent to ${user.email}` : `${user.name} can now sign in`);
      reset();
      onOpenChange(false);
    },
    onError: (err) => {
      attempt.settle(err);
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
              customerIds: access.customerIds,
              newClients: typedClients(access),
              features: access.features,
            });
          }}
        >
          {errors.form && (
            <FormError>
              {errors.form}
            </FormError>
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
            <Button type="submit" disabled={mutation.isPending || !name.trim() || !access.roleKey || access.features?.length === 0}>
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
  const tenant = useTenantKey();
  const [access, setAccess] = useState<AccessFormValue>({ roleKey: user.role.key, scopeType: user.scopeType, vendorIds: user.vendors.map((v) => v.id), customerIds: user.customers.map((c) => c.id), newClients: [], newClient: "", features: user.features });
  const [status, setStatus] = useState<"active" | "disabled" | "invited">(user.status);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const mutation = useMutation({
    mutationFn: () => {
      const changedAccess =
        access.roleKey !== user.role.key ||
        access.scopeType !== user.scopeType ||
        access.vendorIds.slice().sort().join() !== user.vendors.map((v) => v.id).sort().join() ||
        access.customerIds.slice().sort().join() !== user.customers.map((c) => c.id).sort().join() ||
        typedClients(access).length > 0;
      // Left out means unchanged; null gives the whole role back.
      const changedFeatures = (access.features?.slice().sort().join() ?? null) !== (user.features?.slice().sort().join() ?? null);
      return api<UserListItem>(`/users/${user.membershipId}`, {
        method: "PATCH",
        body: {
          version: user.version,
          ...(changedAccess ? { roleKey: access.roleKey, scopeType: access.scopeType, vendorIds: access.vendorIds, customerIds: access.customerIds, newClients: typedClients(access) } : {}),
          ...(changedFeatures ? { features: access.features } : {}),
          ...(status !== user.status && status !== "invited" ? { status } : {}),
        },
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "users"] });
      void qc.invalidateQueries({ queryKey: [tenant, "customers"] });
      toast.success("Access updated");
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "version_conflict") {
        void qc.invalidateQueries({ queryKey: [tenant, "users"] });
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
            <FormError>
              {errors.form}
            </FormError>
          )}
          <AccessFields value={access} onChange={setAccess} errors={errors} />
          {inviteUrl && (
            <div className="grid gap-2 rounded-xl bg-surface-inset p-4 text-sm">
              <span className="font-medium">Set-password link (one-time, 7 days)</span>
              <input readOnly value={inviteUrl} onFocus={(e) => e.target.select()} className="h-10 w-full truncate rounded-md bg-card px-3 font-mono text-xs" aria-label="Set-password link" />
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
              <Button type="submit" disabled={mutation.isPending || access.features?.length === 0}>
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
  const tenant = useTenantKey();
  const can = useCan();
  const myMembership = useSession((s) => s.me?.membership?.id);
  const { value: search, term, inputProps: searchProps } = useSearchTerm();
  const [status, setStatus] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [editing, setEditing] = useState<UserListItem | null>(null);

  const query = useInfiniteQuery({
    queryKey: [tenant, "users", term, status],
    queryFn: ({ pageParam, signal }) => api<Page<UserListItem>>("/users", { query: { search: term, status, limit: 50, cursor: pageParam }, signal }),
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
        description="Who can sign in, what they can do, and which truck owners they can see."
        actions={
          canManage && (
            <Button onClick={() => setInviteOpen(true)}>
              <UserPlus aria-hidden /> Add user
            </Button>
          )
        }
      />

      <Panel bodyClassName="p-0">
        <div className="flex flex-col gap-3 p-5 sm:flex-row sm:px-6">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-[1.125rem] -translate-y-1/2 text-ink-3" aria-hidden />
            <TextInput
              aria-label="Search users"
              placeholder="Search by name, email or phone"
              className="rounded-full border-transparent bg-surface-inset pl-11"
              {...searchProps}
            />
          </div>
          <NativeSelect aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="sm:w-44">
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="invited">Invited</option>
            <option value="disabled">Disabled</option>
          </NativeSelect>
        </div>

        {query.isError && !query.data ? (
          <QueryError query={query} what="Users" card={false} />
        ) : query.isLoading ? (
          <div className="grid gap-2 px-5 pb-5 sm:px-6">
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
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th scope="col" className="h-10 px-6 font-medium">User</th>
                    <th scope="col" className="h-10 px-3 font-medium">Role</th>
                    <th scope="col" className="h-10 px-3 font-medium">Access</th>
                    <th scope="col" className="h-10 px-3 font-medium">Status</th>
                    <th scope="col" className="h-10 px-3 font-medium">Last sign-in</th>
                    <th scope="col" className="h-10 px-6"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {users.map((u) => (
                    <tr key={u.membershipId}>
                      <td className="px-6 py-3">
                        <p className="flex items-center gap-1.5 font-medium">
                          {u.name}
                          {u.mfaEnabled && <ShieldCheck className="size-3.5 text-status-good" aria-label="Two-factor enabled" />}
                        </p>
                        <p className="text-xs text-ink-3">{u.email ?? u.phone}</p>
                      </td>
                      <td className="px-3 py-3">
                        {u.role.name}
                        {u.features && (
                          <div className="mt-1">
                            <FeatureTag features={u.features} />
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 text-ink-3">
                        {accessText(u)}
                      </td>
                      <td className="px-3 py-3"><StatusPill styles={USER_STATUS} value={u.status} marker="dot" className="gap-1.5" /></td>
                      <td className="px-3 py-3 text-ink-3">
                        {u.lastLoginAt ? formatDistanceToNow(new Date(u.lastLoginAt), { addSuffix: true }) : "Never"}
                      </td>
                      <td className="px-6 py-3 text-right">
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
                <li key={u.membershipId} className="flex items-start gap-3 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{u.name}</p>
                    <p className="truncate text-xs text-ink-3">{u.email ?? u.phone}</p>
                    <p className="mt-1.5 text-xs text-ink-3">
                      {u.role.name} · {accessText(u)}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <StatusPill styles={USER_STATUS} value={u.status} marker="dot" className="gap-1.5" />
                      <FeatureTag features={u.features} />
                    </div>
                  </div>
                  {canManage && u.membershipId !== myMembership && (
                    <Button variant="outline" size="sm" onClick={() => setEditing(u)}>Edit</Button>
                  )}
                </li>
              ))}
            </ul>
            {query.hasNextPage && (
              <div className="border-t border-border p-4 text-center">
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
