"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OwnerFileItem } from "@vms/contracts";
import { FileText, Loader2, Paperclip, Upload } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { QueryError } from "@/components/common/query-error";
import { Panel, Skeleton } from "@/components/common/page";
import { formatWhen } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage, isNetworkError } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { openFile, uploadFile } from "@/lib/upload";

/**
 * The LR copy of a trip, kept as proof: the current copy, and every earlier one below it. Uploading
 * again never removes the old copy; who uploaded each and when is shown with it.
 */
export function LrCopyPanel({ tripId }: { tripId: string }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const can = useCan();
  const input = useRef<HTMLInputElement>(null);
  const files = useQuery({
    queryKey: [tenant, "trip", tripId, "lr-copies"],
    queryFn: () => api<OwnerFileItem[]>("/files", { query: { ownerType: "trip", ownerId: tripId } }),
  });
  const upload = useMutation({
    // Uploaded straight away, not queued: a file kept on the device is only sent with a change that
    // uses it (offline engine), and an LR copy has none, so a queued copy would never reach the server.
    mutationFn: (file: File) => uploadFile("trip", tripId, file),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "trip", tripId, "lr-copies"] });
      void qc.invalidateQueries({ queryKey: [tenant, "trips"] });
      void qc.invalidateQueries({ queryKey: [tenant, "trip", tripId] });
      void qc.invalidateQueries({ queryKey: [tenant, "board"] });
      toast.success("LR copy saved");
    },
    onError: (e) => toast.error(isNetworkError(e) ? "No connection: the LR copy was not saved. Upload it again when you are back online." : errorMessage(e)),
  });
  const items = files.data ?? [];
  const current = items[0];

  return (
    <Panel title="LR copy" description="A photo or PDF of the signed lorry receipt. Earlier copies are kept.">
      {files.isError && !files.data ? (
        <QueryError query={files} what="LR copy" card={false} />
      ) : files.isLoading ? (
        <Skeleton className="h-16" />
      ) : (
        <div className="grid gap-3 text-sm">
          {current ? (
            <ul className="divide-y divide-border">
              {items.map((f) => (
                <li key={f.id} className={`flex items-center gap-3 py-2 ${f.current ? "" : "opacity-70"}`}>
                  <FileText className="size-4 shrink-0 text-ink-3" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {f.fileName}
                      {!f.current && <span className="ml-2 text-xs font-normal text-muted-foreground">(earlier copy)</span>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {f.uploadedByName ?? "Unknown"} · {formatWhen(f.createdAt)}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" aria-label={`Open ${f.fileName}`} onClick={() => void openFile(f.id).catch((e) => toast.error(errorMessage(e)))}>
                    <Paperclip aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">No LR copy uploaded yet.</p>
          )}
          {can("trip.update") && (
            <div>
              <input
                ref={input}
                type="file"
                className="sr-only"
                aria-label="LR copy file"
                accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) upload.mutate(file);
                }}
              />
              <Button size="sm" variant={current ? "outline" : "default"} disabled={upload.isPending} onClick={() => input.current?.click()}>
                {upload.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
                {current ? "Upload a new copy" : "Upload LR copy"}
              </Button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
