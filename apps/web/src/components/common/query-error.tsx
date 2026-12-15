"use client";

import { AlertTriangle, Lock, SearchX } from "lucide-react";
import { EmptyState } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import { ApiError, errorMessage } from "@/lib/api/client";

/**
 * A load that failed, in the same look as the empty states: no access (403), not found (404), or
 * could not load (network, 5xx…) with "Try again". `what` names the thing, e.g. "Trips".
 */
export function QueryError({
  query,
  what,
  card = true,
}: {
  query: { error: unknown; refetch: () => unknown; isFetching?: boolean };
  what: string;
  card?: boolean;
}) {
  const status =
    query.error instanceof ApiError ? query.error.status : undefined;
  const body =
    status === 403 ? (
      <EmptyState
        icon={Lock}
        title="You don't have access"
        text={`Your role cannot see ${what.toLowerCase()}. Ask an administrator if you need it.`}
      />
    ) : status === 404 ? (
      <EmptyState
        icon={SearchX}
        title="Not found"
        text={`${what}: it may have been deleted, or the link is out of date.`}
      />
    ) : (
      <EmptyState
        icon={AlertTriangle}
        title={`${what} could not load`}
        text={errorMessage(query.error)}
        action={
          <Button
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            Try again
          </Button>
        }
      />
    );
  return card ? <div className="vms-card">{body}</div> : body;
}
