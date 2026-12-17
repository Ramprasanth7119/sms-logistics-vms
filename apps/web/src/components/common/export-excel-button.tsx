"use client";

import { useMutation } from "@tanstack/react-query";
import { FileSpreadsheet, Loader2 } from "lucide-react";
import type { Permission } from "@vms/permissions";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { downloadFile, errorMessage } from "@/lib/api/client";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";

/**
 * "Excel" button for a list's header: downloads the list as a formatted .xlsx with the list's own
 * filters. Hidden for anyone who may not read the list (the server checks the same permission).
 */
export function ExportExcelButton({
  path,
  query,
  name,
  permission,
  label = "Excel",
  size,
}: {
  /** The list's export route, e.g. "/trips/export". */
  path: string;
  /** The list's current filters (paging is added by the server). */
  query?: Record<string, string | undefined>;
  /** File name stem: "trips" downloads trips-2026-12-17.xlsx if the server gives no name. */
  name: string;
  /** The permission that reads the list. */
  permission: Permission;
  label?: string;
  size?: "sm";
}) {
  const can = useCan();
  const download = useMutation({
    mutationFn: () => downloadFile(path, query, `${name}-${localToday()}.xlsx`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!can(permission)) return null;
  return (
    <Button variant="outline" size={size} disabled={download.isPending} onClick={() => download.mutate()} title="Download this list as an Excel file">
      {download.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <FileSpreadsheet aria-hidden />} {label}
    </Button>
  );
}
