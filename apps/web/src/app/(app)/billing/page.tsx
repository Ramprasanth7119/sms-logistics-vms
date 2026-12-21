"use client";

import { useQuery } from "@tanstack/react-query";
import type { FinanceSummary } from "@vms/contracts";
import { AlertTriangle, Banknote, FileClock, IndianRupee, Percent, Plus, Receipt, Wallet } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { SummaryStrip } from "@/components/common/kpi";
import { PageHeader, Skeleton } from "@/components/common/page";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { QueryError } from "@/components/common/query-error";
import { TabPanel, UnderlineTabs } from "@/components/common/tabs";
import { Invoices, NewInvoiceDialog } from "@/components/finance/billing/invoices";
import { BillDialog, Bills } from "@/components/finance/billing/bills";
import { PaymentDialog, Payments } from "@/components/finance/billing/payments";
import { Gst } from "@/components/finance/billing/gst";
import { TripPayments } from "@/components/trips/trip-payments";

type Tab = "trips" | "invoices" | "bills" | "payments" | "gst";

function BillingScreen() {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const tab = (useSearchParams().get("tab") as Tab | null) ?? "trips";
  const [dialog, setDialog] = useState<"invoice" | "bill" | "payment" | null>(null);
  const summary = useQuery({ queryKey: [tenant, "finance", "summary"], queryFn: () => api<FinanceSummary>("/finance/summary") });
  const s = summary.data;
  const tabs: { key: Tab; label: string }[] = [
    { key: "trips", label: "Trip payments" },
    { key: "invoices", label: "Invoices" },
    { key: "bills", label: "Supplier bills" },
    { key: "payments", label: "Payments" },
    { key: "gst", label: "GST & ageing" },
  ];
  return (
    <>
      <PageHeader
        title="Billing & payments"
        description="GST invoices for completed trips, supplier bills, payments and what is owed."
        actions={
          <>
            {can("payment.manage") && (
              <Button variant="outline" onClick={() => setDialog("payment")}>
                <Banknote aria-hidden /> Record payment
              </Button>
            )}
            {can("finance.create") && (
              <Button variant="outline" onClick={() => setDialog("bill")}>
                <Receipt aria-hidden /> Add bill
              </Button>
            )}
            {can("invoice.manage") && (
              <Button onClick={() => setDialog("invoice")}>
                <Plus aria-hidden /> New invoice
              </Button>
            )}
          </>
        }
      />
      <SummaryStrip
        items={[
          { label: "Receivable", icon: IndianRupee, tone: "info", value: s ? formatMoney(s.receivables.total) : "—" },
          { label: "Overdue receivable", icon: AlertTriangle, tone: "bad", value: s ? formatMoney(String(Number(s.receivables.total) - Number(s.receivables.current))) : "—" },
          { label: "Payable", icon: Wallet, tone: "warn", value: s ? formatMoney(s.payables.total) : "—" },
          { label: "Net GST (month)", icon: Percent, tone: "neutral", value: s ? formatMoney(s.gst.net) : "—" },
          { label: "Trips to bill", icon: FileClock, tone: "brand", value: s?.unbilledTrips ?? "—", onClick: can("invoice.manage") ? () => setDialog("invoice") : undefined },
        ]}
      />
      <UnderlineTabs variant="pill" label="Billing sections" panelId="billing-panel" scroll tabs={tabs} value={tab} onChange={(key) => router.replace(`/billing?tab=${key}`)} />
      <TabPanel id="billing-panel" value={tab}>
        {tab === "trips" && <TripPayments />}
        {tab === "invoices" && <Invoices />}
        {tab === "bills" && <Bills />}
        {tab === "payments" && <Payments />}
        {tab === "gst" && (s ? <Gst data={s} /> : summary.isError ? <QueryError query={summary} what="GST and ageing" /> : <Skeleton className="h-[26.25rem] rounded-2xl" />)}
      </TabPanel>
      {dialog === "invoice" && <NewInvoiceDialog onClose={() => setDialog(null)} />}
      {dialog === "bill" && <BillDialog onClose={() => setDialog(null)} />}
      {dialog === "payment" && <PaymentDialog onClose={() => setDialog(null)} />}
    </>
  );
}

export default function BillingPage() {
  return (
    <Suspense>
      <BillingScreen />
    </Suspense>
  );
}
