"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { AuditLogItem, Page } from "@vms/contracts";
import { ChevronDown, Loader2, ScrollText } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { EmptyState, PageHeader, Panel, Skeleton, TABLE_HEAD } from "@/components/common/page";
import { NativeSelect } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { actionCategory, describeAction } from "@/lib/audit-labels";
import { useSession } from "@/lib/auth/session";
import { cn } from "@/lib/utils";
import { QueryError } from "@/components/common/query-error";

const CATEGORY_STYLE: Record<ReturnType<typeof actionCategory>, { label: string; slot: number }> = {
  security: { label: "Security", slot: 1 },
  access: { label: "Access", slot: 2 },
  files: { label: "Files", slot: 3 },
  other: { label: "Other", slot: 4 },
};

const ENTITY_TYPES = ["", "session", "user", "membership", "file", "tenant"];

export default function AuditPage() {
  const tenant = useTenantKey();
  const tz = useSession((s) => s.me?.tenant?.timezone);
  const [entityType, setEntityType] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const query = useInfiniteQuery({
    queryKey: [tenant, "audit", "list", entityType],
    queryFn: ({ pageParam }) => api<Page<AuditLogItem>>("/audit-logs", { query: { entityType, limit: 50, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium", timeZone: tz });

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every security event and change in your organization. Entries cannot be edited or deleted, and each is chained to the previous one so tampering is detectable."
      />
      <Panel bodyClassName="p-0">
        <div className="flex items-center gap-3 border-b border-border px-5 py-4">
          <NativeSelect aria-label="Filter by record type" value={entityType} onChange={(e) => setEntityType(e.target.value)} className="w-52">
            {ENTITY_TYPES.map((t) => (
              <option key={t} value={t}>
                {t ? `${t[0]!.toUpperCase()}${t.slice(1)}s` : "All record types"}
              </option>
            ))}
          </NativeSelect>
          <p className="ml-auto hidden text-xs text-muted-foreground sm:block">Times shown in {tz}</p>
        </div>
        {query.isError && !query.data ? (
          <QueryError query={query} what="Audit log" card={false} />
        ) : query.isLoading ? (
          <div className="grid gap-2 p-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState icon={ScrollText} title="No entries" text="Nothing has been recorded for this filter yet." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th scope="col" className="h-10 px-4 font-medium">When</th>
                  <th scope="col" className="h-10 px-3 font-medium">Who</th>
                  <th scope="col" className="h-10 px-3 font-medium">What</th>
                  <th scope="col" className="h-10 px-3 font-medium">Category</th>
                  <th scope="col" className="h-10 px-4"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((item) => {
                  const cat = CATEGORY_STYLE[actionCategory(item.action)];
                  const expanded = open === item.id;
                  return (
                    <Fragment key={item.id}>
                      <tr className="hover:bg-[var(--row-hover)]">
                        <td className="num px-4 py-3 text-[13px] whitespace-nowrap text-ink-3">{fmt.format(new Date(item.occurredAt))}</td>
                        <td className="px-3 py-3">{item.actor.name ?? (item.actor.type === "anonymous" ? "Unknown visitor" : "System")}</td>
                        <td className="px-3 py-3">{describeAction(item.action)}</td>
                        <td className="px-3 py-3">
                          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                            <span className="size-2 rounded-full" style={{ background: `var(--series-${cat.slot})` }} aria-hidden />
                            {cat.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : item.id)}>
                            Details <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} aria-hidden />
                          </Button>
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-surface-inset hover:bg-surface-inset">
                          <td colSpan={5} className="px-4 py-4">
                            <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
                              <dt className="text-muted-foreground">Action</dt>
                              <dd className="font-mono">{item.action}</dd>
                              <dt className="text-muted-foreground">Record</dt>
                              <dd className="font-mono">
                                {item.entityType} {item.entityId}
                              </dd>
                              <dt className="text-muted-foreground">IP / device</dt>
                              <dd>
                                {item.ip ?? "—"} · {item.userAgent ?? "—"}
                              </dd>
                              <dt className="text-muted-foreground">Correlation id</dt>
                              <dd className="font-mono">{item.correlationId ?? "—"}</dd>
                              {item.before != null && (
                                <>
                                  <dt className="text-muted-foreground">Before</dt>
                                  <dd>
                                    <pre className="overflow-x-auto rounded-[10px] bg-card p-3 font-mono text-xs">{JSON.stringify(item.before, null, 2)}</pre>
                                  </dd>
                                </>
                              )}
                              {item.after != null && (
                                <>
                                  <dt className="text-muted-foreground">After</dt>
                                  <dd>
                                    <pre className="overflow-x-auto rounded-[10px] bg-card p-3 font-mono text-xs">{JSON.stringify(item.after, null, 2)}</pre>
                                  </dd>
                                </>
                              )}
                            </dl>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {query.hasNextPage && (
          <div className="border-t border-border p-3 text-center">
            <Button variant="ghost" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
              {query.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />}
              Load older entries
            </Button>
          </div>
        )}
      </Panel>
    </>
  );
}
