import "server-only";
import {
  billInput,
  billListQuery,
  categoryInput,
  categoryUpdate,
  closePeriodRequest,
  entryActionRequest,
  entryInput,
  entryListQuery,
  entryUpdate,
  invoiceInput,
  invoiceListQuery,
  isoDate,
  paymentInput,
  paymentListQuery,
  pnlQuery,
  versioned,
} from "@vms/contracts";
import { z } from "zod";
import { route } from "@/server/core/router";
import { billingService } from "./billing.service";
import { financeService } from "./finance.service";

// Port of apps/api/src/modules/finance/finance.controller.ts (@Controller("finance")).

const summaryQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
const versionBody = z.object(versioned);

// ── categories ──
route({ method: "GET", path: "/finance/categories", access: { permissions: ["finance.read"] }, handler: ({ auth }) => financeService.categories(auth!) });
route({ method: "POST", path: "/finance/categories", access: { permissions: ["tenant.settings.update"] }, body: categoryInput, handler: ({ auth, body }) => financeService.createCategory(auth!, body) });
route({
  method: "PATCH",
  path: "/finance/categories/:id",
  access: { permissions: ["tenant.settings.update"] },
  uuidParams: ["id"],
  body: categoryUpdate,
  handler: ({ auth, params, body }) => financeService.updateCategory(auth!, params.id!, body),
});

// ── entries ──
route({ method: "GET", path: "/finance/entries", access: { permissions: ["finance.read"] }, query: entryListQuery, handler: ({ query }) => financeService.list(query) });
route({ method: "GET", path: "/finance/entries/:id", access: { permissions: ["finance.read"] }, uuidParams: ["id"], handler: ({ params }) => financeService.get(params.id!) });
route({ method: "POST", path: "/finance/entries", access: { permissions: ["finance.create"] }, body: entryInput, handler: ({ auth, body }) => financeService.create(auth!, body) });
route({
  method: "PATCH",
  path: "/finance/entries/:id",
  access: { permissions: ["finance.create"] },
  uuidParams: ["id"],
  body: entryUpdate,
  handler: ({ auth, params, body }) => financeService.update(auth!, params.id!, body),
});
for (const [action, permission] of [
  ["submit", "finance.create"],
  ["approve", "finance.approve"],
  ["reject", "finance.approve"],
  ["post", "finance.post"],
] as const) {
  route({
    method: "POST",
    path: `/finance/entries/:id/${action}`,
    access: { permissions: [permission] },
    status: 200,
    uuidParams: ["id"],
    body: entryActionRequest,
    handler: ({ auth, params, body }) => financeService.transition(auth!, params.id!, action, body),
  });
}
route({
  method: "POST",
  path: "/finance/entries/:id/reverse",
  access: { permissions: ["finance.post"] },
  status: 200,
  uuidParams: ["id"],
  body: entryActionRequest,
  handler: ({ auth, params, body }) => financeService.reverse(auth!, params.id!, body),
});

// ── reports ──
route({ method: "GET", path: "/finance/pnl", access: { permissions: ["finance.read"] }, query: pnlQuery, handler: ({ query }) => financeService.pnl(query) });
route({ method: "GET", path: "/finance/summary", access: { permissions: ["finance.read"] }, query: summaryQuery, handler: ({ auth, query }) => billingService.summary(auth!, query) });
route({
  method: "POST",
  path: "/finance/period",
  access: { permissions: ["finance.period_close"] },
  status: 200,
  body: closePeriodRequest,
  handler: ({ auth, body }) => financeService.closePeriod(auth!, body.until),
});

// ── invoices ──
route({ method: "GET", path: "/finance/invoices", access: { permissions: ["finance.read"] }, query: invoiceListQuery, handler: ({ query }) => billingService.listInvoices(query) });
route({ method: "GET", path: "/finance/invoices/:id", access: { permissions: ["finance.read"] }, uuidParams: ["id"], handler: ({ params }) => billingService.getInvoice(params.id!) });
route({ method: "POST", path: "/finance/invoices", access: { permissions: ["invoice.manage"] }, body: invoiceInput, handler: ({ auth, body }) => billingService.createInvoice(auth!, body) });
route({
  method: "POST",
  path: "/finance/invoices/:id/issue",
  access: { permissions: ["invoice.manage"] },
  status: 200,
  uuidParams: ["id"],
  body: versionBody,
  handler: ({ auth, params, body }) => billingService.issueInvoice(auth!, params.id!, body.version),
});
route({
  method: "POST",
  path: "/finance/invoices/:id/cancel",
  access: { permissions: ["invoice.manage"] },
  status: 200,
  uuidParams: ["id"],
  body: entryActionRequest,
  handler: ({ auth, params, body }) => billingService.cancelInvoice(auth!, params.id!, body),
});
route({
  method: "GET",
  path: "/finance/customers/:id/unbilled-trips",
  access: { permissions: ["invoice.manage"] },
  uuidParams: ["id"],
  handler: ({ params }) => billingService.unbilledTrips(params.id!),
});

// ── bills ──
route({ method: "GET", path: "/finance/bills", access: { permissions: ["finance.read"] }, query: billListQuery, handler: ({ query }) => billingService.listBills(query) });
route({ method: "POST", path: "/finance/bills", access: { permissions: ["finance.create"] }, body: billInput, handler: ({ auth, body }) => billingService.createBill(auth!, body) });
route({
  method: "POST",
  path: "/finance/bills/:id/approve",
  access: { permissions: ["finance.approve"] },
  status: 200,
  uuidParams: ["id"],
  body: versionBody,
  handler: ({ auth, params, body }) => billingService.approveBill(auth!, params.id!, body.version),
});
route({
  method: "POST",
  path: "/finance/bills/:id/cancel",
  access: { permissions: ["finance.approve"] },
  status: 200,
  uuidParams: ["id"],
  body: versionBody,
  handler: ({ auth, params, body }) => billingService.cancelBill(auth!, params.id!, body.version),
});

// ── payments ──
route({ method: "GET", path: "/finance/payments", access: { permissions: ["finance.read"] }, query: paymentListQuery, handler: ({ query }) => billingService.listPayments(query) });
route({ method: "POST", path: "/finance/payments", access: { permissions: ["payment.manage"] }, body: paymentInput, handler: ({ auth, body }) => billingService.createPayment(auth!, body) });
