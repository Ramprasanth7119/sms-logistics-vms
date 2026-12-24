"use client";

import { Check, Minus } from "lucide-react";
import Link from "next/link";
import { DataTable, Panel } from "@/components/common/page";
import { LINK, TD, TH } from "./milk-ui";
import { milkPageAccess, PREVIEW_ROLES } from "./role-preview";

const Yes = () => (
  <span className="inline-flex items-center gap-1 text-status-good">
    <Check className="size-4" aria-hidden /> <span className="sr-only">Yes</span>
  </span>
);
const No = () => (
  <span className="inline-flex items-center gap-1 text-ink-3">
    <Minus className="size-4" aria-hidden /> <span className="sr-only">No</span>
  </span>
);

/**
 * Role preview (admin only): which Milk pages each kind of login gets, from the same rules the menu
 * and the address guard use. A preview only: it does not change any login or permission.
 */
export function MilkRoles() {
  const rows = milkPageAccess();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Panel title="Who sees which Milk page" description="Worked out from the real menu rules. Changing who sees what is a decision for the lead, not a setting here." bodyClassName="p-0">
        <DataTable
          head={
            <>
              <th className={TH}>Page</th>
              {PREVIEW_ROLES.map((r) => (
                <th key={r.id} className={`${TH} text-center`} title={r.detail}>
                  {r.label}
                </th>
              ))}
            </>
          }
        >
          {rows.map((r) => (
            <tr key={r.href}>
              <td className={TD}>
                <Link href={r.href} className={LINK}>
                  {r.label}
                </Link>
                {r.adminOnly && <span className="ml-2 text-[0.8125rem] text-ink-3">admin only</span>}
              </td>
              {PREVIEW_ROLES.map((role) => (
                <td key={role.id} className={`${TD} text-center`}>
                  {r.open[role.id] ? <Yes /> : <No />}
                </td>
              ))}
            </tr>
          ))}
        </DataTable>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="The logins">
          <ul className="grid gap-2 text-sm">
            {PREVIEW_ROLES.map((r) => (
              <li key={r.id}>
                <b className="font-semibold">{r.label}:</b> <span className="text-ink-2">{r.detail}.</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="A Milk desk">
          <p className="text-sm text-ink-2">It lands on the Command Center and keeps its usual Trips and Sheet pages beside the Milk ones. On a phone its first tabs are Command and Tracking. It never sees amounts.</p>
        </Panel>
      </div>
    </div>
  );
}
