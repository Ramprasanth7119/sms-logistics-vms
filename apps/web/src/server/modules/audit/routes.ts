import "server-only";
import { type ListAuditLogsQuery, listAuditLogsQuery } from "@vms/contracts";
import { auditService } from "../../core/audit";
import { route } from "../../core/router";

// Port of apps/api/src/modules/audit/audit.controller.ts.
route<unknown, ListAuditLogsQuery>({
  method: "GET",
  path: "/audit-logs",
  access: { permissions: ["audit.read"] },
  query: listAuditLogsQuery,
  handler: ({ query }) => auditService.list(query),
});
