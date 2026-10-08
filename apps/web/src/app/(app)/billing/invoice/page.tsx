"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { InvoiceDetail } from "@vms/contracts";
import { ArrowLeft, Printer, Send } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { toast } from "sonner";
import { EmptyState, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { INVOICE_STATUS, useInvalidateFinance } from "@/components/finance/finance-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/format";

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const rest = r < 20 ? ONES[r]! : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` ${ONES[r % 10]}` : ""}`;
  return [h ? `${ONES[h]} Hundred` : "", rest].filter(Boolean).join(" ");
}

/** Indian numbering: 1,23,45,678.50 → "One Crore Twenty Three Lakh … Rupees and Fifty Paise Only". */
function rupeesInWords(value: string): string {
  const [r, p = "0"] = Number(value).toFixed(2).split(".");
  let n = Number(r);
  const parts: string[] = [];
  for (const [size, name] of [
    [10_000_000, "Crore"],
    [100_000, "Lakh"],
    [1000, "Thousand"],
  ] as const) {
    const q = Math.floor(n / size);
    if (q) parts.push(`${q >= 1000 ? rupeesInWords(String(q)).replace(/ Rupees.*$/, "") : below1000(q)} ${name}`);
    n %= size;
  }
  if (n) parts.push(below1000(n));
  const paise = Number(p);
  return `${parts.join(" ") || "Zero"} Rupees${paise ? ` and ${below1000(paise)} Paise` : ""} Only`;
}

function address(a: Record<string, unknown> | null | undefined): string {
  if (!a) return "";
  return ["line1", "line2", "city", "state", "postalCode"]
    .map((k) => a[k])
    .filter((x) => typeof x === "string" && x)
    .join(", ");
}

function InvoiceView() {
  const id = useSearchParams().get("id") ?? "";
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateFinance();
  const q = useQuery({ queryKey: [tenant, "finance", "invoice", id], queryFn: () => api<InvoiceDetail>(`/finance/invoices/${id}`), enabled: !!id });
  const issue = useMutation({
    mutationFn: (inv: InvoiceDetail) => api<InvoiceDetail>(`/finance/invoices/${inv.id}/issue`, { method: "POST", body: { version: inv.version } }),
    onSuccess: (inv) => {
      invalidate();
      toast.success(`Invoice ${inv.number} issued`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  if (q.isLoading) return <Skeleton className="h-[600px] rounded-[var(--radius)]" />;
  const inv = q.data;
  if (!inv) return <EmptyState icon={Printer} title="Invoice not found" text="It may have been removed, or you do not have access." />;
  const intra = inv.taxType === "intra";
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link href="/billing" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Billing
        </Link>
        <div className="flex items-center gap-2">
          <StatusPill styles={INVOICE_STATUS} value={inv.status} />
          {inv.status === "draft" && can("invoice.manage") && (
            <Button onClick={() => issue.mutate(inv)} disabled={issue.isPending}>
              <Send aria-hidden /> Issue invoice
            </Button>
          )}
          <Button variant="outline" onClick={() => window.print()}>
            <Printer aria-hidden /> Print / PDF
          </Button>
        </div>
      </div>
      <article className="mx-auto max-w-4xl rounded-[var(--radius)] border border-border bg-card p-6 text-sm text-card-foreground sm:p-10 print:border-0 print:p-0" data-testid="tax-invoice">
        <header className="flex flex-col justify-between gap-4 border-b border-border pb-5 sm:flex-row">
          <div>
            <p className="text-lg font-semibold">{inv.seller.name}</p>
            {inv.branch && <p className="text-muted-foreground">{address(inv.branch.address) || inv.branch.name}</p>}
            {inv.supplierGstin && <p>GSTIN: {inv.supplierGstin}</p>}
          </div>
          <div className="sm:text-right">
            <p className="text-xl font-semibold tracking-tight">{inv.status === "draft" ? "DRAFT INVOICE" : "TAX INVOICE"}</p>
            <p>
              No. <span className="font-medium">{inv.number ?? "— (assigned on issue)"}</span>
            </p>
            <p>Date: {formatDate(inv.invoiceDate)}</p>
            <p>Due: {formatDate(inv.dueDate)}</p>
          </div>
        </header>
        <section className="grid gap-4 border-b border-border py-5 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Bill to</p>
            <p className="font-medium">{inv.customer.name}</p>
            {address(inv.customerAddress) && <p className="text-muted-foreground">{address(inv.customerAddress)}</p>}
            {inv.customerGstin ? <p>GSTIN: {inv.customerGstin}</p> : <p className="text-muted-foreground">Unregistered</p>}
          </div>
          <div className="sm:text-right">
            <p>Place of supply: {inv.placeOfSupply ?? "—"}</p>
            <p>Tax: {intra ? "CGST + SGST (intra-state)" : "IGST (inter-state)"}</p>
            <p>Reverse charge: No</p>
          </div>
        </section>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th className="py-2 pr-2 font-medium">#</th>
                <th className="py-2 pr-2 font-medium">Description</th>
                <th className="py-2 pr-2 font-medium">SAC</th>
                <th className="py-2 pr-2 text-right font-medium">Qty</th>
                <th className="py-2 pr-2 text-right font-medium">Rate</th>
                <th className="py-2 pr-2 text-right font-medium">GST</th>
                <th className="py-2 text-right font-medium">Taxable value</th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l, i) => (
                <tr key={l.id} className="border-b border-border align-top">
                  <td className="py-2 pr-2 tabular-nums">{i + 1}</td>
                  <td className="py-2 pr-2">{l.description}</td>
                  <td className="py-2 pr-2">{l.hsnSac}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">
                    {Number(l.quantity)} {l.unit}
                  </td>
                  <td className="py-2 pr-2 text-right tabular-nums">{formatMoney(l.rate)}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">{Number(l.gstRate)}%</td>
                  <td className="py-2 text-right tabular-nums">{formatMoney((Number(l.amount) - Number(l.discount)).toFixed(2))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <section className="mt-5 flex flex-col gap-6 sm:flex-row sm:justify-between">
          <div className="max-w-sm">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Amount in words</p>
            <p className="font-medium">{rupeesInWords(inv.total)}</p>
            {inv.notes && <p className="mt-3 text-muted-foreground">{inv.notes}</p>}
          </div>
          <dl className="grid min-w-64 grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            <dt className="text-muted-foreground">Taxable value</dt>
            <dd className="text-right tabular-nums">{formatMoney(inv.taxable)}</dd>
            {intra ? (
              <>
                <dt className="text-muted-foreground">CGST</dt>
                <dd className="text-right tabular-nums">{formatMoney(inv.cgst)}</dd>
                <dt className="text-muted-foreground">SGST</dt>
                <dd className="text-right tabular-nums">{formatMoney(inv.sgst)}</dd>
              </>
            ) : (
              <>
                <dt className="text-muted-foreground">IGST</dt>
                <dd className="text-right tabular-nums">{formatMoney(inv.igst)}</dd>
              </>
            )}
            <dt className="border-t border-border pt-1 font-semibold">Total</dt>
            <dd className="border-t border-border pt-1 text-right font-semibold tabular-nums">{formatMoney(inv.total)}</dd>
            {Number(inv.paid) > 0 && (
              <>
                <dt className="text-muted-foreground">Received</dt>
                <dd className="text-right tabular-nums">{formatMoney(inv.paid)}</dd>
                <dt className="font-medium">Balance due</dt>
                <dd className="text-right font-medium tabular-nums">{formatMoney(inv.balance)}</dd>
              </>
            )}
          </dl>
        </section>
        {inv.payments.length > 0 && (
          <section className="mt-6 border-t border-border pt-4 print:hidden">
            <p className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">Payments</p>
            <ul className="text-sm">
              {inv.payments.map((p) => (
                <li key={p.id} className="flex justify-between py-0.5">
                  <span>
                    {formatDate(p.date)} · {p.mode.replace("_", " ")}
                    {p.reference && ` · ${p.reference}`}
                  </span>
                  <span className="tabular-nums">{formatMoney(p.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {inv.cancelReason && <p className="mt-4 text-status-critical">Cancelled: {inv.cancelReason}</p>}
        <footer className="mt-10 flex justify-between text-xs text-muted-foreground">
          <span>This is a computer-generated invoice.</span>
          <span>For {inv.seller.name} · Authorised signatory</span>
        </footer>
      </article>
    </>
  );
}

export default function InvoicePage() {
  return (
    <Suspense>
      <InvoiceView />
    </Suspense>
  );
}
