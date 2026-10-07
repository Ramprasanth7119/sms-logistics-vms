"use client";

import { useState } from "react";
import { TopBar } from "@/legacy/components/layout/topbar";
import { mockInvoices } from "@/legacy/mock-data";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  FileText, Plus, Download, IndianRupee, CheckCircle2, Clock, AlertTriangle,
  Truck, ArrowRight, Printer, Send, Receipt
} from "lucide-react";
import { cn } from "@/lib/utils";

const statusConfig = {
  "Paid": { color: "text-emerald-400", bg: "bg-emerald-500/15 border-emerald-500/30" },
  "Partial": { color: "text-amber-400", bg: "bg-amber-500/15 border-amber-500/30" },
  "Unpaid": { color: "text-red-400", bg: "bg-red-500/15 border-red-500/30" },
  "Overdue": { color: "text-red-500", bg: "bg-red-600/15 border-red-600/30" },
};

export default function BillingPage() {
  const [selectedInv, setSelectedInv] = useState<string>("INV-2024-0101");
  const [activeTab, setActiveTab] = useState("invoices");

  const invoice = mockInvoices.find(i => i.id === selectedInv);

  return (
    <div className="flex flex-col h-full">
      <TopBar title="Billing & Finance" subtitle="GST-compliant invoicing & payments" />

      {/* KPIs */}
      <div className="px-6 py-3 app-topbar grid grid-cols-4 gap-4">
        {[
          { label: "This Month Revenue", value: "₹1.24 Cr", icon: IndianRupee, color: "text-emerald-400" },
          { label: "Outstanding", value: "₹32.4 L", icon: Clock, color: "text-amber-400" },
          { label: "Invoices Raised", value: "247", icon: FileText, color: "text-blue-400" },
          { label: "GST Collected", value: "₹22.3 L", icon: Receipt, color: "text-violet-400" },
        ].map(kpi => (
          <div key={kpi.label} className="flex items-center gap-3">
            <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center bg-slate-800")}>
              <kpi.icon className={cn("w-5 h-5", kpi.color)} />
            </div>
            <div>
              <p className={cn("text-lg font-bold", kpi.color)}>{kpi.value}</p>
              <p className="text-xs text-slate-500">{kpi.label}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="px-6 pt-4 border-b app-border flex gap-4 app-surface">
        {["invoices", "payments", "gst-reports", "ledger"].map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={cn(
              "pb-3 text-sm font-medium border-b-2 transition-all capitalize",
              activeTab === tab
                ? "border-blue-500 text-blue-500"
                : "border-transparent app-text-muted hover:app-text"
            )}
          >
            {tab.replace("-", " ")}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-hidden flex p-6 gap-5">
        {/* Invoice List */}
        <div className="w-96 space-y-3 overflow-y-auto shrink-0">
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-medium app-text-2">Invoices</p>
            <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-7">
              <Plus className="w-3 h-3 mr-1" /> New Invoice
            </Button>
          </div>

          {mockInvoices.map((inv, i) => {
            const config = statusConfig[inv.status as keyof typeof statusConfig];
            const isSelected = inv.id === selectedInv;
            return (
              <motion.div
                key={inv.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.1 }}
                onClick={() => setSelectedInv(inv.id)}
                className={cn(
                  "border rounded-xl p-4 cursor-pointer transition-all hover:brightness-110",
                  config.bg,
                  isSelected && "ring-2 ring-blue-500/50"
                )}
              >
                <div className="flex justify-between items-start mb-2">
                  <div>
                    <p className="text-sm font-bold text-white">{inv.invoiceNumber}</p>
                    <p className="text-xs text-slate-400">{inv.date}</p>
                  </div>
                  <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full border", config.bg, config.color)}>
                    {inv.status}
                  </span>
                </div>
                <div className="flex items-center gap-1 text-xs app-text-muted mb-2">
                  <span className="truncate">{inv.consignor}</span>
                  <ArrowRight className="w-3 h-3 shrink-0" />
                  <span className="truncate">{inv.consignee}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="app-text-faint">Total: <span className="app-text font-medium">₹{inv.total.toLocaleString("en-IN")}</span></span>
                  {inv.outstanding > 0 && (
                    <span className="text-amber-400">Due: ₹{inv.outstanding.toLocaleString("en-IN")}</span>
                  )}
                </div>
                {inv.status === "Partial" && (
                  <div className="mt-2">
                    <Progress value={(inv.paid / inv.total) * 100} className="h-1" />
                    <p className="text-xs text-slate-600 mt-0.5">
                      ₹{inv.paid.toLocaleString("en-IN")} of ₹{inv.total.toLocaleString("en-IN")} paid
                    </p>
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>

        {/* Invoice Detail */}
        {invoice && (
          <motion.div
            key={invoice.id}
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            className="flex-1 overflow-y-auto"
          >
            {/* GST Invoice */}
            <div className="bg-white text-slate-900 rounded-2xl p-8 shadow-2xl max-w-2xl">
              {/* Header */}
              <div className="flex justify-between items-start mb-6 pb-6 border-b border-slate-200">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center">
                      <Truck className="w-4 h-4 text-white" />
                    </div>
                    <div>
                      <p className="font-bold text-slate-900 text-lg">V ONE LOGISTICS PVT LTD</p>
                      <p className="text-xs text-slate-500">GSTIN: 27AABCV1234R1Z5 · HSN: {invoice.hsnCode}</p>
                    </div>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">Plot 45, MIDC Andheri East, Mumbai - 400093</p>
                  <p className="text-xs text-slate-500">Ph: +91 22 1234 5678 · info@vonelogistics.in</p>
                </div>
                <div className="text-right">
                  <p className="text-2xl font-bold text-blue-600">TAX INVOICE</p>
                  <p className="text-sm font-semibold text-slate-700">{invoice.invoiceNumber}</p>
                  <p className="text-xs text-slate-500">Date: {invoice.date}</p>
                  <p className="text-xs text-slate-500">Due: {invoice.dueDate}</p>
                </div>
              </div>

              {/* Parties */}
              <div className="grid grid-cols-2 gap-6 mb-6">
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase mb-1">Billed To (Consignor)</p>
                  <p className="font-semibold text-slate-800">{invoice.consignor}</p>
                  <p className="text-xs text-slate-500 mt-0.5">GSTIN: {invoice.gstin}</p>
                  <p className="text-xs text-slate-500">Origin: {invoice.from}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase mb-1">Consignee</p>
                  <p className="font-semibold text-slate-800">{invoice.consignee}</p>
                  <p className="text-xs text-slate-500 mt-0.5">Destination: {invoice.to}</p>
                  <p className="text-xs text-slate-500">Vehicle: {invoice.vehicleNo}</p>
                </div>
              </div>

              {/* LR & E-Way */}
              <div className="bg-blue-50 rounded-lg p-3 mb-4 grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-slate-500">LR Number: </span>
                  <span className="font-semibold text-blue-700">{invoice.lrNumber}</span>
                </div>
                <div>
                  <span className="text-slate-500">E-Way Bill: </span>
                  <span className="font-semibold text-blue-700">{invoice.ewayBill}</span>
                </div>
              </div>

              {/* Items Table */}
              <table className="w-full text-sm mb-6">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="text-left py-2 px-3 text-xs font-semibold text-slate-600">Description</th>
                    <th className="text-right py-2 px-3 text-xs font-semibold text-slate-600">Amount (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2 px-3 text-slate-700">Freight Charges ({invoice.from} → {invoice.to})</td>
                    <td className="py-2 px-3 text-right text-slate-800 font-medium">{invoice.freight.toLocaleString("en-IN")}</td>
                  </tr>
                  {invoice.loading > 0 && (
                    <tr>
                      <td className="py-2 px-3 text-slate-700">Loading/Unloading Charges</td>
                      <td className="py-2 px-3 text-right text-slate-800 font-medium">{(invoice.loading + invoice.unloading).toLocaleString("en-IN")}</td>
                    </tr>
                  )}
                  <tr className="bg-slate-50">
                    <td className="py-2 px-3 font-medium text-slate-700">Subtotal</td>
                    <td className="py-2 px-3 text-right font-semibold text-slate-800">{invoice.subtotal.toLocaleString("en-IN")}</td>
                  </tr>
                  {invoice.cgst > 0 && (
                    <>
                      <tr>
                        <td className="py-2 px-3 text-slate-600 text-xs">CGST @ 9%</td>
                        <td className="py-2 px-3 text-right text-slate-700 text-xs">{invoice.cgst.toLocaleString("en-IN")}</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 text-slate-600 text-xs">SGST @ 9%</td>
                        <td className="py-2 px-3 text-right text-slate-700 text-xs">{invoice.sgst.toLocaleString("en-IN")}</td>
                      </tr>
                    </>
                  )}
                  {invoice.igst > 0 && (
                    <tr>
                      <td className="py-2 px-3 text-slate-600 text-xs">IGST @ 18%</td>
                      <td className="py-2 px-3 text-right text-slate-700 text-xs">{invoice.igst.toLocaleString("en-IN")}</td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-blue-600">
                    <td className="py-3 px-3 font-bold text-white text-base rounded-bl-lg">TOTAL AMOUNT</td>
                    <td className="py-3 px-3 text-right font-bold text-white text-lg rounded-br-lg">₹{invoice.total.toLocaleString("en-IN")}</td>
                  </tr>
                </tfoot>
              </table>

              {/* Payment Status */}
              <div className="flex justify-between items-center bg-slate-50 rounded-lg p-3 mb-4 text-sm">
                <div>
                  <p className="text-slate-500">Amount Paid</p>
                  <p className="text-lg font-bold text-emerald-600">₹{invoice.paid.toLocaleString("en-IN")}</p>
                </div>
                <div>
                  <p className="text-slate-500">Outstanding</p>
                  <p className={cn("text-lg font-bold", invoice.outstanding > 0 ? "text-red-500" : "text-emerald-600")}>
                    ₹{invoice.outstanding.toLocaleString("en-IN")}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Payment Terms</p>
                  <p className="font-semibold text-slate-700">{invoice.paymentTerms}</p>
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-3">
                <Button size="sm" className="flex-1 bg-blue-600 hover:bg-blue-700 text-white">
                  <Printer className="w-4 h-4 mr-2" /> Print
                </Button>
                <Button size="sm" variant="outline" className="flex-1 border-slate-300 text-slate-700 hover:bg-slate-50">
                  <Download className="w-4 h-4 mr-2" /> PDF
                </Button>
                <Button size="sm" variant="outline" className="flex-1 border-slate-300 text-slate-700 hover:bg-slate-50">
                  <Send className="w-4 h-4 mr-2" /> Send
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </div>
    </div>
  );
}

