// One server pattern for "Download Excel" on every list. A list export calls the same service that
// feeds the list, page by page, with the same filters. So scoping (col()), search and status tabs
// are the list's own, and the permission is the one the list route has. Rows are capped to keep the
// request inside Vercel's 60 s and memory; a note in the file says when the cap cut it short.
import "server-only";
import type { Page } from "@vms/contracts";
import { todayIST } from "@vms/domain";
import type { z } from "zod";
import type { Permission } from "@vms/permissions";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { tx } from "../../core/mongo";
import { HEAVY_THROTTLE } from "../../core/rate-limit";
import { route } from "../../core/router";
import { collectRows } from "./collect";
import { buildSheet, XLSX_TYPE, type SheetColumn } from "./sheet";

/** Page size asked of the list service (the largest the lists allow). */
const PAGE = 200;

interface ListExport<T, Q extends { cursor?: string; limit: number }> {
  /** Route path, e.g. "/trips/export". */
  path: string;
  /** The permission (or all of the permissions) of the list's own route. */
  permission: Permission | Permission[];
  /** As on the list's route: refuse self-scoped callers (drivers). */
  denySelf?: boolean;
  /** The list's query schema without paging: the export takes the same filters. */
  query: z.ZodType<Omit<Q, "cursor" | "limit">>;
  /** File name stem ("trips" gives trips-2026-12-17.xlsx) and worksheet title. */
  name: string;
  title: string;
  fetchPage: (auth: AuthContext, query: Q) => Promise<Page<T>>;
  columns: SheetColumn<T>[];
}

export function registerListExport<T, Q extends { cursor?: string; limit: number }>(def: ListExport<T, Q>) {
  route({
    method: "GET",
    path: def.path,
    throttle: HEAVY_THROTTLE,
    access: { permissions: [def.permission].flat() },
    denySelf: def.denySelf,
    query: def.query,
    handler: async ({ auth, query }) => {
      const filters = query as Omit<Q, "cursor" | "limit">;
      const { rows, truncated } = await collectRows<T>((cursor) => def.fetchPage(auth!, { ...filters, cursor, limit: PAGE } as unknown as Q));
      await tx(() =>
        auditService.record({
          action: "list.exported",
          entityType: "list",
          entityId: auth!.tenantId!,
          after: { list: def.name, filters, rows: rows.length, truncated: !!truncated },
        }),
      );
      const body = await buildSheet({ title: def.title, columns: def.columns, rows, truncated });
      return new Response(body as unknown as BodyInit, {
        status: 200,
        headers: {
          "content-type": XLSX_TYPE,
          "content-disposition": `attachment; filename="${def.name}-${todayIST()}.xlsx"`,
          "cache-control": "no-store",
          ...(truncated ? { "x-export-truncated": "true" } : {}),
        },
      });
    },
  });
}
