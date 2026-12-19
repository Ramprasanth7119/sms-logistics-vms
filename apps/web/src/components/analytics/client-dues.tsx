"use client";

import type { TripPaymentFilter, TripPaymentTotal } from "@vms/contracts";
import { sumDecimals } from "@vms/domain";
import { useState } from "react";
import { QueryError } from "@/components/common/query-error";
import { TripPaymentSheet, useTripPayments } from "@/components/trips/trip-payments";
import { useClientOptions } from "@/lib/api/queries";
import { Card, rupees } from "./kit";

type Totals = Record<TripPaymentFilter, TripPaymentTotal>;

const KEYS = ["unbilled", "billed", "overdue", "paid"] as const;
const add = (parts: Totals[]): Totals =>
  Object.fromEntries(
    KEYS.map((k) => [k, { trips: parts.reduce((n, p) => n + p[k].trips, 0), amount: sumDecimals(parts.map((p) => p[k].amount)), withoutFreight: parts.reduce((n, p) => n + p[k].withoutFreight, 0) }]),
  ) as Totals;
/** Everything the clients still owe: not billed yet, plus billed and not paid. */
const notPaid = (t: Totals) => ({ amount: sumDecimals([t.unbilled.amount, t.billed.amount]), trips: t.unbilled.trips + t.billed.trips });
const trips = (n: number) => `${n} ${n === 1 ? "trip" : "trips"}`;

/** What clients owe today, over all completed trips (the page's period does not apply). */
export function ClientDues() {
  const [open, setOpen] = useState<TripPaymentFilter | null>(null);
  const q = useTripPayments();
  const clients = useClientOptions().data ?? [];
  const d = q.data;
  const main = new Set(clients.map((c) => c.id));
  const rows = d
    ? [
        ...clients.map((c) => ({ label: c.label, t: add(d.clients.filter((x) => !x.thirdParty && x.customer?.id === c.id)) })),
        { label: "3PL and others", t: add(d.clients.filter((x) => x.thirdParty || !x.customer || !main.has(x.customer.id))) },
      ]
    : [];
  return (
    <Card id="an-dues" className="ds-an-span-12" eyebrow="All completed trips, as of today · freight without GST" title="Payments from clients">
      {!d ? (
        q.isError ? <QueryError query={q} what="Client payments" /> : <span className="ds-skel" style={{ height: 180 }} />
      ) : (
        <>
          <dl className="ds-an-kpis ds-an-dues-kpis">
            <div className="ds-an-dues-main">
              <dt>Not paid</dt>
              <dd className="ds-num">{rupees(notPaid(d).amount)}</dd>
              <dd className="ds-an-dues-note">{trips(notPaid(d).trips)}, unbilled and billed</dd>
            </div>
            {(
              [
                ["overdue", "Overdue"],
                ["billed", "Billed, payment due"],
                ["unbilled", "Unbilled"],
                ["paid", "Paid"],
              ] as const
            ).map(([k, label]) => (
              <div key={k}>
                <dt>{label}</dt>
                <dd className={k === "overdue" && d.overdue.trips > 0 ? "ds-num ds-an-dues-late" : "ds-num"}>
                  {rupees(d[k].amount)}
                </dd>
                <dd className="ds-an-dues-note">
                  {trips(d[k].trips)}
                  {d[k].withoutFreight > 0 && `, ${d[k].withoutFreight} without freight`}
                </dd>
                <dd className="ds-an-dues-note">
                  <button type="button" aria-label={`View ${k} trips`} onClick={() => setOpen(k)}>
                    View trips
                  </button>
                </dd>
              </div>
            ))}
          </dl>
          <table className="ds-an-dues">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Not paid</th>
                <th scope="col">Overdue</th>
                <th scope="col">Billed</th>
                <th scope="col">Unbilled</th>
                <th scope="col">Paid</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ label, t }) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td data-label="Not paid"><strong>{rupees(notPaid(t).amount)}</strong></td>
                  <td data-label="Overdue" className={t.overdue.trips > 0 ? "ds-an-dues-late" : undefined}>{rupees(t.overdue.amount)}</td>
                  <td data-label="Billed">{rupees(t.billed.amount)}</td>
                  <td data-label="Unbilled">{rupees(t.unbilled.amount)}</td>
                  <td data-label="Paid">{rupees(t.paid.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <TripPaymentSheet payment={open} onClose={() => setOpen(null)} />
        </>
      )}
    </Card>
  );
}
