"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DOCUMENT_TYPE_LABELS,
  DOCUMENT_TYPES,
  type DocumentItem,
  type DocumentOwnerType,
  type Page,
  REQUIRED_DOCUMENTS,
} from "@vms/contracts";
import { FileText, History, Loader2, Paperclip, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, FormError, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, Skeleton } from "@/components/common/page";
import { FormRow } from "@/components/common/sheet-form";
import { EXPIRY_STATUS, StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatDate } from "@/lib/format";
import { orNull, useFormState } from "@/lib/forms";
import { openFile, uploadOrQueue } from "@/lib/upload";
import { QueryError } from "@/components/common/query-error";

type Mode = { kind: "add"; docType?: string } | { kind: "renew" | "edit"; doc: DocumentItem };

function DocumentDialog({ ownerType, ownerId, mode, onClose }: { ownerType: DocumentOwnerType; ownerId: string; mode: Mode; onClose: () => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const existing = mode.kind === "add" ? null : mode.doc;
  const f = useFormState({
    docType: mode.kind === "add" ? (mode.docType ?? DOCUMENT_TYPES[ownerType][0]) : existing!.docType,
    number: mode.kind === "edit" ? (existing!.number ?? "") : mode.kind === "renew" ? (existing!.number ?? "") : "",
    issuedOn: mode.kind === "edit" ? (existing!.issuedOn ?? "") : "",
    expiresOn: mode.kind === "edit" ? (existing!.expiresOn ?? "") : "",
    issuingAuthority: existing?.issuingAuthority ?? "",
    notes: mode.kind === "edit" ? (existing!.notes ?? "") : "",
  });
  const [file, setFile] = useState<File | null>(null);
  const v = f.values;

  const save = useMutation({
    mutationFn: async () => {
      const fileId = file ? await uploadOrQueue(ownerType, ownerId, file) : undefined;
      const common = {
        number: orNull(v.number),
        issuedOn: orNull(v.issuedOn),
        expiresOn: orNull(v.expiresOn),
        issuingAuthority: orNull(v.issuingAuthority),
        notes: orNull(v.notes),
        ...(fileId ? { fileId } : {}),
      };
      if (mode.kind === "add") return api<DocumentItem>("/documents", { method: "POST", body: { ownerType, ownerId, docType: v.docType, ...common } });
      if (mode.kind === "renew") return api<DocumentItem>(`/documents/${existing!.id}/renew`, { method: "POST", body: { ...common, version: existing!.version } });
      return api<DocumentItem>(`/documents/${existing!.id}`, { method: "PATCH", body: { ...common, version: existing!.version } });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "documents"] });
      void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
      void qc.invalidateQueries({ queryKey: [tenant, "drivers"] });
      toast.success(mode.kind === "renew" ? "Document renewed" : mode.kind === "add" ? "Document added" : "Document updated");
      onClose();
    },
    onError: f.fail,
  });

  const title = mode.kind === "add" ? "Add document" : mode.kind === "renew" ? `Renew ${DOCUMENT_TYPE_LABELS[existing!.docType]}` : `Edit ${DOCUMENT_TYPE_LABELS[existing!.docType]}`;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {mode.kind === "renew" ? "The current version is kept in the history." : "Expiry dates drive the compliance view and the reminders before expiry."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            f.clearErrors();
            save.mutate();
          }}
        >
          {f.formError && <FormError>{f.formError}</FormError>}
          {mode.kind === "add" && (
            <Field label="Document type" error={f.errors.docType}>
              {(id) => (
                <NativeSelect id={id} value={v.docType} onChange={f.set("docType")}>
                  {DOCUMENT_TYPES[ownerType].map((t) => (
                    <option key={t} value={t}>
                      {DOCUMENT_TYPE_LABELS[t]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
          {v.docType === "id_proof" && (
            <p className="tone-warning rounded-2xl px-4 py-3 text-[0.8125rem]">
              Do not record full Aadhaar numbers. If an Aadhaar card is used as ID proof, enter only the last 4 digits and upload a masked copy.
            </p>
          )}
          <FormRow>
            <Field label="Number" error={f.errors.number}>
              {(id) => <TextInput id={id} value={v.number} onChange={f.set("number")} />}
            </Field>
            <Field label="Issuing authority" error={f.errors.issuingAuthority}>
              {(id) => <TextInput id={id} value={v.issuingAuthority} onChange={f.set("issuingAuthority")} />}
            </Field>
          </FormRow>
          <FormRow>
            <Field label="Issued on" error={f.errors.issuedOn}>
              {(id) => <TextInput id={id} type="date" value={v.issuedOn} onChange={f.set("issuedOn")} />}
            </Field>
            <Field label="Expires on" error={f.errors.expiresOn}>
              {(id) => <TextInput id={id} type="date" value={v.expiresOn} onChange={f.set("expiresOn")} />}
            </Field>
          </FormRow>
          <Field label="Scan or photo (PDF or image, up to 4 MB)" error={f.errors.fileId}>
            {(id) => (
              <input
                id={id}
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="text-sm file:mr-3 file:h-9 file:rounded-full file:border-0 file:bg-surface-inset file:px-4 file:text-sm file:font-medium"
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {mode.kind === "renew" ? "Renew" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Current documents of a vehicle / driver / vendor, with missing required ones, history and actions. */
export function DocumentsPanel({ ownerType, ownerId, canManage }: { ownerType: DocumentOwnerType; ownerId: string; canManage: boolean }) {
  const tenant = useTenantKey();
  const [mode, setMode] = useState<Mode | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const docs = useQuery({
    queryKey: [tenant, "documents", ownerType, ownerId, showHistory],
    queryFn: () => api<Page<DocumentItem>>("/documents", { query: { ownerType, ownerId, includeHistory: showHistory ? "true" : undefined, limit: 200 } }),
  });
  const items = docs.data?.items ?? [];
  const missing = (REQUIRED_DOCUMENTS[ownerType] ?? []).filter((t) => !items.some((d) => d.docType === t && d.current));

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={() => setShowHistory((h) => !h)} aria-pressed={showHistory}>
          <History aria-hidden /> {showHistory ? "Hide history" : "Show history"}
        </Button>
        {canManage && (
          <Button size="sm" onClick={() => setMode({ kind: "add" })}>
            <Plus aria-hidden /> Add document
          </Button>
        )}
      </div>
      {docs.isError && !docs.data ? (
        <QueryError query={docs} what="Documents" card={false} />
      ) : docs.isLoading ? (
        <Skeleton className="h-40" />
      ) : items.length === 0 && missing.length === 0 ? (
        <EmptyState icon={FileText} title="No documents" text="Add registration, insurance and other documents with their expiry dates." />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface-inset">
          {missing.map((t) => (
            <li key={`missing-${t}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="min-w-[11rem] flex-1">
                <p className="font-medium">{DOCUMENT_TYPE_LABELS[t]}</p>
                <p className="text-[0.8125rem] text-ink-3">Required document not on file</p>
              </div>
              <StatusPill styles={EXPIRY_STATUS} value="missing" />
              {canManage && (
                <Button size="sm" variant="outline" onClick={() => setMode({ kind: "add", docType: t })}>
                  Add
                </Button>
              )}
            </li>
          ))}
          {items.map((d) => (
            <li key={d.id} className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 ${d.current ? "" : "opacity-60"}`}>
              <div className="min-w-[11rem] flex-1">
                <p className="font-medium">
                  {DOCUMENT_TYPE_LABELS[d.docType] ?? d.docType}
                  {!d.current && <span className="ml-2 text-xs font-normal text-muted-foreground">(previous version)</span>}
                </p>
                <p className="text-[0.8125rem] text-ink-3">
                  {[d.number, d.issuingAuthority].filter(Boolean).join(" · ") || "—"}
                  {d.expiresOn && ` · expires ${formatDate(d.expiresOn)}`}
                  {d.daysToExpiry !== null && d.current && d.daysToExpiry >= 0 && d.daysToExpiry <= 30 && ` (${d.daysToExpiry} days)`}
                </p>
              </div>
              <StatusPill styles={EXPIRY_STATUS} value={d.expiryStatus} />
              {d.file && (
                <Button size="sm" variant="ghost" onClick={() => void openFile(d.file!.id).catch((e) => toast.error(errorMessage(e)))} aria-label={`Open ${d.file.fileName}`}>
                  <Paperclip aria-hidden />
                </Button>
              )}
              {canManage && d.current && (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setMode({ kind: "edit", doc: d })}>
                    Edit
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setMode({ kind: "renew", doc: d })}>
                    <RefreshCw aria-hidden /> Renew
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {mode && <DocumentDialog ownerType={ownerType} ownerId={ownerId} mode={mode} onClose={() => setMode(null)} />}
    </div>
  );
}
