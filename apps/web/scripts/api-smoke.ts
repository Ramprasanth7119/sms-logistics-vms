/* eslint-disable @typescript-eslint/no-explicit-any -- the smoke test reads loosely typed JSON responses */
/**
 * End-to-end check of the operations APIs (board, advances, Excel import) through the real router,
 * against a throwaway database built from the sheets. Run from apps/web:
 *
 *   IMPORT_ADMIN_PASSWORD=... npx tsx --conditions=react-server --tsconfig tsconfig.json scripts/api-smoke.ts
 *
 * Uses MONGODB_DB + "_smoke" and drops its collections at the end; the real database is not touched.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) if (existsSync(f)) process.loadEnvFile(f);
process.env.MONGODB_DB = `${process.env.MONGODB_DB ?? "vms"}_smoke`;
process.env.RUN_JOBS_IN_PROCESS = "false";

const password = process.env.IMPORT_ADMIN_PASSWORD ?? "";
const docs = resolve(process.env.USERPROFILE ?? ".", "Documents");
const downloads = resolve(process.env.USERPROFILE ?? ".", "Downloads");
const FILES = {
  trucks: resolve(downloads, "MRF truck details.xlsx"),
  booking: resolve(docs, "Today Booking.xlsx"),
  indent: resolve(docs, "Indent Sheet.xlsx"),
};

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

async function main() {
  await import("@/server/modules");
  const { dispatch } = await import("@/server/core/router");
  const { importLiveData } = await import("@/server/seed/run");
  const { mongoClient } = await import("@/server/core/mongo");

  console.log(`database: ${process.env.MONGODB_DB}`);
  const t0 = Date.now();
  const report = await importLiveData({
    trucksFile: FILES.trucks,
    bookingFile: FILES.booking,
    indentFile: FILES.indent,
    tenantName: "SMS Logistics",
    tenantSlug: "sms-logistics",
    adminEmail: "admin@smslogistics.in",
    adminName: "SMS Logistics Admin",
    adminPassword: password,
    // The sheets are from 1–8 Oct 2026: judge "in transit" as on 8 Oct so the checks do not age.
    referenceDate: "2026-10-08",
    reset: true,
  });
  console.log(`imported in ${((Date.now() - t0) / 1000).toFixed(1)}s`, JSON.stringify(report.trips));

  let token = "";
  /** The admin's current access token; a slow database can make the run outlast its 15-minute life. */
  const admin = { token: "" };
  const call = async <T = any>(method: string, path: string, body?: unknown, retried = false): Promise<{ status: number; data: T }> => {
    const url = new URL(`http://localhost/api/v1${path}`);
    const res = await dispatch(
      new Request(url, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": "10.0.0.1" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      url.pathname.replace(/^\/api\/v1\//, "").split("/"),
    );
    const text = await res.text();
    if (res.status === 401 && !retried && admin.token && token === admin.token) {
      token = "";
      const again = await call("POST", "/auth/login", { email: "admin@smslogistics.in", password }, true);
      admin.token = token = again.data.accessToken;
      return call<T>(method, path, body, true);
    }
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  const timed = async <T>(label: string, fn: () => Promise<T>) => {
    const s = Date.now();
    const r = await fn();
    console.log(`      ${label}: ${Date.now() - s} ms`);
    return r;
  };

  const login = await call("POST", "/auth/login", { email: "admin@smslogistics.in", password });
  check("login", login.status === 200 && !!login.data?.accessToken, `status ${login.status}`);
  token = admin.token = login.data.accessToken;

  // ── board ──
  const board = await timed("GET /board", () => call("GET", "/board"));
  const counts = board.data.counts as Record<string, number>;
  check("board loads", board.status === 200 && board.data.rows.length === board.data.total, `${board.data.total} vehicles · ${JSON.stringify(counts)}`);
  check("board counts add up", Object.values(counts).reduce((a, b) => a + b, 0) === board.data.total);
  check("board shows in-transit and placed trucks", counts.in_transit > 0 && counts.waiting_loading > 0);
  const mrf = (await call("GET", "/vendors?limit=50")).data.items.find((v: any) => v.code === "MRF");
  const mrfBoard = await call("GET", `/board?vendorId=${mrf.id}`);
  check("board filters to the MRF fleet", mrfBoard.data.total === 36, `${mrfBoard.data.total} MRF trucks`);
  const searched = await call("GET", `/board?search=${encodeURIComponent(board.data.rows[0].registrationNumber.slice(-4))}`);
  check("board search", searched.data.rows.some((r: any) => r.vehicleId === board.data.rows[0].vehicleId));

  const free = board.data.rows.find((r: any) => r.status === "available" && r.driver);
  check("a free truck with a driver exists", !!free);
  const pos = await call("PATCH", `/board/vehicles/${free.vehicleId}/position`, { location: "Krishnagiri toll plaza", odometerKm: 182400, version: free.vehicleVersion });
  check("report location + KM", pos.status === 200, `status ${pos.status} ${JSON.stringify(pos.data).slice(0, 120)}`);
  const lower = await call("PATCH", `/board/vehicles/${free.vehicleId}/position`, { odometerKm: 1000, version: pos.data.version });
  check("lower KM reading is refused", lower.status === 422, `status ${lower.status}`);
  const stale = await call("PATCH", `/board/vehicles/${free.vehicleId}/position`, { location: "x place", version: free.vehicleVersion });
  check("stale version is refused", stale.status === 409, `status ${stale.status}`);

  const load = await call("POST", "/board/load", { vehicleId: free.vehicleId, origin: "MRF TCR", destination: "SALEM FDC", lrNumber: "SMOKE-1", freightAmount: 21000 });
  check("load a free truck", load.status === 201 && load.data.status === "assigned" && load.data.driver?.id === free.driver.id, `status ${load.status} ${load.data.status ?? JSON.stringify(load.data).slice(0, 160)}`);
  const again = await call("POST", "/board/load", { vehicleId: free.vehicleId, origin: "A place", destination: "B place" });
  check("a busy truck cannot be loaded twice", again.status === 409, `status ${again.status}`);
  const row = async () => (await call("GET", "/board")).data.rows.find((r: any) => r.vehicleId === free.vehicleId);
  check("board: waiting for loading", (await row()).status === "waiting_loading");
  let trip = load.data;
  for (const [action, expected] of [
    ["start", "in_transit"],
    ["arrive", "waiting_unloading"],
    ["complete", "available"],
  ] as const) {
    const r = await call("POST", `/trips/${trip.id}/${action}`, { version: trip.version });
    trip = r.data;
    check(`trip ${action} → ${expected}`, r.status === 200 && (await row()).status === expected, `status ${r.status} ${r.status !== 200 ? JSON.stringify(r.data).slice(0, 160) : ""}`);
  }

  // ── advances ──
  const limits = await call("GET", "/advances/limits");
  check("advance limits", limits.status === 200 && limits.data.trip.max === 5000);
  const badLimits = await call("PUT", "/advances/limits", { limits: { food: { min: 900, max: 100 } } });
  check("limits with lower above upper are refused", badLimits.status === 422, `status ${badLimits.status}`);
  const newLimits = await call("PUT", "/advances/limits", { limits: { food: { min: 50, max: 1200 } } });
  check("change one type's limits, others kept", newLimits.status === 200 && newLimits.data.food.max === 1200 && newLimits.data.trip.max === 5000, JSON.stringify(newLimits.data?.food));
  const reset = await call("PUT", "/advances/limits", { limits: { food: { min: 100, max: 1000 } } });
  check("limits reset", reset.status === 200 && reset.data.food.max === 1000);
  const driverId = free.driver.id;
  const over = await call("POST", "/advances", { driverId, type: "food", amount: 5000 });
  check("over-limit advance is refused", over.status === 422, over.data?.errors?.[0]?.message ?? `status ${over.status}`);
  const req = await call("POST", "/advances", { driverId, type: "unloading", amount: 1800, narration: "Salem FDC unloading" });
  check("request an advance", req.status === 201 && req.data.status === "requested" && req.data.vehicle?.id === free.vehicleId, `status ${req.status} ${req.data.code ?? JSON.stringify(req.data).slice(0, 120)}`);
  const dup = await call("POST", "/advances", { driverId, type: "unloading", amount: 1800 });
  check("duplicate request is refused", dup.status === 409, `status ${dup.status}`);
  const noBank = await call("GET", `/drivers/${driverId}/bank`);
  check("driver without a bank account reads as null", noBank.status === 200 && noBank.data === null, `status ${noBank.status} ${JSON.stringify(noBank.data)}`);
  const bank = await call("PUT", `/drivers/${driverId}/bank`, { accountName: free.driver.name, accountNumber: "032471779445", ifsc: "sbin0001234", bankName: "SBI" });
  check("save driver bank account (leading zero kept, IFSC upper-cased)", bank.status === 200 && bank.data.accountNumber === "032471779445" && bank.data.ifsc === "SBIN0001234", JSON.stringify(bank.data));
  const readBank = await call("GET", `/drivers/${driverId}/bank`);
  check("read the saved bank account back", readBank.status === 200 && readBank.data?.accountNumber === "032471779445" && readBank.data?.ifsc === "SBIN0001234", JSON.stringify(readBank.data));
  const noRef = await call("POST", `/advances/${req.data.id}/pay`, { paymentReference: "", version: req.data.version });
  check("paying needs a UTR", noRef.status === 422, `status ${noRef.status}`);
  const paid = await call("POST", `/advances/${req.data.id}/pay`, { paymentReference: "UTR4455667788", paymentMode: "bank_transfer", version: req.data.version });
  check("pay with UTR", paid.status === 200 && paid.data.status === "paid" && paid.data.paymentReference === "UTR4455667788", `status ${paid.status}`);
  const paidTwice = await call("POST", `/advances/${req.data.id}/pay`, { paymentReference: "UTR000111", version: paid.data.version });
  check("cannot pay twice", paidTwice.status === 409, `status ${paidTwice.status}`);
  const req2 = await call("POST", "/advances", { driverId, type: "food", amount: 300 });
  {
    // "All" lists the advances waiting for payment first; paging through it returns each advance once.
    const all = (await call("GET", "/advances?limit=200")).data.items as any[];
    const firstOther = all.findIndex((a) => a.status !== "requested");
    const lastWaiting = all.map((a) => a.status).lastIndexOf("requested");
    check("'All' shows advances waiting for payment first", all.some((a) => a.id === req2.data.id) && (firstOther === -1 || lastWaiting < firstOther), all.map((a) => a.status).join(","));
    const seen: string[] = [];
    let cursor = "";
    for (let i = 0; i < 200; i++) {
      const pg = (await call("GET", `/advances?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).data;
      seen.push(...pg.items.map((a: any) => a.id));
      if (!pg.nextCursor) break;
      cursor = pg.nextCursor;
    }
    check("'All' pages through every advance once, in the same order", seen.join() === all.map((a) => a.id).join(), `${seen.length} vs ${all.length}`);
  }
  const reuse = await call("POST", `/advances/${req2.data.id}/pay`, { paymentReference: "UTR4455667788", version: req2.data.version });
  check("a UTR cannot be used twice", reuse.status === 422, `status ${reuse.status}`);
  const rej = await call("POST", `/advances/${req2.data.id}/reject`, { reason: "Already given in cash", version: req2.data.version });
  check("reject with reason", rej.status === 200 && rej.data.status === "rejected", `status ${rej.status}`);
  const fe = await call("GET", `/finance/entries?limit=200`);
  check("paid advance is a driver expense in finance", (fe.data.items ?? []).some((e: any) => e.source === "advance" && e.reference === "UTR4455667788"), `status ${fe.status}`);
  const summary = await call("GET", "/advances/summary");
  check("advance summary", summary.status === 200 && summary.data.paidToday.count >= 1, JSON.stringify(summary.data));
  const statement = await call("GET", `/drivers/${driverId}/advances`);
  check("driver month statement", statement.status === 200 && Number(statement.data.total) >= 1800, `total ₹${statement.data.total}`);
  const list = await timed("GET /advances", () => call("GET", "/advances?status=paid&limit=20"));
  check("advance list (paid)", list.status === 200 && list.data.items.length > 0 && list.data.items.every((i: any) => i.status === "paid"));
  const searchAdv = await call("GET", `/advances?search=${encodeURIComponent(free.registrationNumber)}`);
  check("advance search by vehicle", searchAdv.data.items.some((i: any) => i.id === req.data.id));

  // ── advances: settlement, recovery, the driver's own account ──
  const settings = await call("GET", "/advances/settings");
  check(
    "settlement settings: unloading and trip are settled, food is not",
    settings.status === 200 && settings.data.limits.unloading.settle === true && settings.data.limits.trip.settle === true && settings.data.limits.food.settle === false,
    JSON.stringify({ from: settings.data?.settleFrom }),
  );
  // Track from the day the advance above was paid, whatever today is.
  const fromDay = paid.data.paidOn as string;
  const setFrom = await call("PUT", "/advances/settings", { limits: {}, settleFrom: fromDay });
  check("track settlement from a date", setFrom.status === 200 && setFrom.data.settleFrom === fromDay && setFrom.data.limits.trip.max === 5000, `status ${setFrom.status}`);
  const det0 = await call("GET", `/advances/${req.data.id}/detail`);
  check("a paid advance carries its whole amount as outstanding", det0.status === 200 && det0.data.advance.balance?.state === "open" && Number(det0.data.advance.balance.outstanding) === 1800, JSON.stringify(det0.data.advance?.balance));
  const openList = await call("GET", "/advances?balance=outstanding&limit=200");
  check(
    "outstanding list: this advance in, imported history before the start date out",
    openList.status === 200 && openList.data.items.some((i: any) => i.id === req.data.id) && openList.data.items.every((i: any) => i.paidOn >= fromDay && Number(i.balance.outstanding) > 0),
    `${openList.data.items?.length} outstanding`,
  );
  const imported = (await call("GET", "/advances?status=paid&limit=200")).data.items.find((i: any) => i.paidOn < fromDay);
  if (imported) check("imported advances before the start date need no settlement", imported.balance?.tracked === false && imported.balance.state === "untracked", JSON.stringify(imported.balance));

  const s1 = await call("POST", `/advances/${req.data.id}/settlements`, { kind: "expense", amount: 1000, category: "unloading", note: "Salem FDC hamali" });
  check(
    "accounts record a settlement: approved at once, balance down",
    s1.status === 201 && s1.data.settlements[0]?.status === "approved" && Number(s1.data.advance.balance.outstanding) === 800 && s1.data.advance.balance.state === "partly_settled",
    `status ${s1.status} ${JSON.stringify(s1.data?.advance?.balance ?? s1.data).slice(0, 160)}`,
  );
  const over1 = await call("POST", `/advances/${req.data.id}/settlements`, { kind: "expense", amount: 900, category: "diesel" });
  check("settling more than is left is refused", over1.status === 422, over1.data?.errors?.[0]?.message ?? `status ${over1.status}`);
  const zero = await call("POST", `/advances/${req.data.id}/settlements`, { kind: "expense", amount: 0, category: "diesel" });
  check("a zero settlement is refused", zero.status === 422, `status ${zero.status}`);
  const noCat = await call("POST", `/advances/${req.data.id}/settlements`, { kind: "expense", amount: 100 });
  check("a settlement needs what it was spent on", noCat.status === 422, `status ${noCat.status}`);

  // The driver signs in with their phone (development SMS log) and sees only their own advances.
  const { smsService } = await import("@/server/infra/sms");
  const grant = await call("POST", `/drivers/${driverId}/app-access`);
  check("give the driver app access", grant.status === 200, `status ${grant.status} ${JSON.stringify(grant.data).slice(0, 160)}`);
  const phone = grant.data.phone as string;
  await call("POST", "/auth/otp/request", { phone });
  const code = smsService.sent.filter((m) => m.to === phone).at(-1)?.text.match(/\d{6}/)?.[0];
  token = "";
  const otp = await call("POST", "/auth/otp/verify", { phone, code });
  check("driver signs in with phone + code", otp.status === 200 && !!otp.data?.accessToken, `status ${otp.status}`);
  const driverToken = otp.data?.accessToken as string;
  const asDriver = async <T = any>(method: string, path: string, body?: unknown) => {
    token = driverToken;
    try {
      return await call<T>(method, path, body);
    } finally {
      token = admin.token;
    }
  };
  token = admin.token;

  const acct = await asDriver("GET", "/account/advances");
  const t = acct.data?.totals ?? {};
  check(
    "driver account: received = settled + recovered + outstanding + no settlement needed",
    acct.status === 200 && Math.abs(Number(t.received) - Number(t.settled) - Number(t.recovered) - Number(t.outstanding) - Number(t.untracked)) < 0.01 && Number(t.outstanding) >= 800,
    JSON.stringify(t),
  );
  check("driver account lists the open advance", acct.data.open.some((a: any) => a.id === req.data.id && Number(a.balance.outstanding) === 800));
  const other = board.data.rows.find((r: any) => r.driver && r.driver.id !== driverId && r.status === "available");
  const otherAdv = await call("POST", "/advances", { driverId: other.driver.id, type: "loading", amount: 700 });
  const peek = await asDriver("GET", `/account/advances/${otherAdv.data.id}`);
  check("a driver cannot open another driver's advance", peek.status === 404, `status ${peek.status}`);
  const peekList = await asDriver("GET", "/account/advances/list?limit=200");
  check("a driver's list holds only their own advances", peekList.status === 200 && peekList.data.items.length > 0 && peekList.data.items.every((i: any) => i.driver?.id === driverId), `${peekList.data.items?.length} items`);
  check("a driver cannot use the office advances list", (await asDriver("GET", "/advances")).status === 403);
  check("a driver cannot open another driver's account", (await asDriver("GET", `/drivers/${other.driver.id}/account`)).status === 403);
  check("a driver cannot settle another driver's advance", (await asDriver("POST", `/account/advances/${otherAdv.data.id}/settlements`, { kind: "expense", amount: 100, category: "food" })).status === 404);

  const ack = await asDriver("POST", `/account/advances/${req.data.id}/acknowledge`);
  check("driver acknowledges receipt", ack.status === 200 && !!ack.data.advance.acknowledgedAt, `status ${ack.status}`);
  const ack2 = await asDriver("POST", `/account/advances/${req.data.id}/acknowledge`);
  check("acknowledging twice changes nothing", ack2.status === 200 && ack2.data.advance.acknowledgedAt === ack.data.advance.acknowledgedAt);
  const ds = await asDriver("POST", `/account/advances/${req.data.id}/settlements`, { kind: "expense", amount: 300, category: "toll", note: "Krishnagiri" });
  check(
    "driver submits a settlement: waiting for accounts, balance unchanged",
    ds.status === 201 && ds.data.settlements.at(-1)?.status === "submitted" && ds.data.settlements.at(-1)?.byRecipient === true && Number(ds.data.advance.balance.outstanding) === 800 && Number(ds.data.advance.balance.pending) === 300,
    `status ${ds.status} ${JSON.stringify(ds.data?.advance?.balance ?? ds.data).slice(0, 160)}`,
  );
  const dsTwice = await asDriver("POST", `/account/advances/${req.data.id}/settlements`, { kind: "expense", amount: 300, category: "toll", note: "Krishnagiri" });
  check("the same settlement submitted twice is refused", dsTwice.status === 409, `status ${dsTwice.status}`);
  const dsOver = await asDriver("POST", `/account/advances/${req.data.id}/settlements`, { kind: "expense", amount: 600, category: "diesel" });
  check("waiting settlements count against what is left", dsOver.status === 422, dsOver.data?.errors?.[0]?.message ?? `status ${dsOver.status}`);
  const dsRec = await asDriver("POST", `/account/advances/${req.data.id}/settlements`, { kind: "recovery", amount: 100, mode: "cash" });
  check("a driver cannot record a recovery", dsRec.status === 403, `status ${dsRec.status}`);
  const q = await asDriver("POST", `/account/advances/${req.data.id}/query`, { text: "I received ₹1,700 only" });
  check("driver raises a query (record unchanged)", q.status === 200 && q.data.advance.query?.text === "I received ₹1,700 only" && q.data.advance.amount === "1800.00", `status ${q.status}`);
  check("a second open query is refused", (await asDriver("POST", `/account/advances/${req.data.id}/query`, { text: "Again" })).status === 409);
  const sum2 = await call("GET", "/advances/summary");
  check("office sees it to review", sum2.data.toReview >= 1 && (await call("GET", "/advances?review=true")).data.items.some((i: any) => i.id === req.data.id), JSON.stringify({ toReview: sum2.data.toReview }));

  const pendingId = ds.data.settlements.at(-1).id as string;
  const pendingVersion = ds.data.settlements.at(-1).version as number;
  check("only accounts approve a settlement", (await asDriver("POST", `/advances/settlements/${pendingId}/approve`, { version: pendingVersion })).status === 403);
  const appr = await call("POST", `/advances/settlements/${pendingId}/approve`, { version: pendingVersion });
  check("accounts approve the driver's settlement", appr.status === 200 && Number(appr.data.advance.balance.outstanding) === 500 && Number(appr.data.advance.balance.pending) === 0, `status ${appr.status}`);
  check("approving twice is refused", (await call("POST", `/advances/settlements/${pendingId}/approve`, { version: pendingVersion + 1 })).status === 409);
  const ans = await call("POST", `/advances/${req.data.id}/query/resolve`, { reply: "₹1,800 sent; ₹100 was the bank charge on your side", version: appr.data.advance.version });
  check("office answers the query", ans.status === 200 && !!ans.data.advance.query?.resolvedAt, `status ${ans.status} ${JSON.stringify(ans.data).slice(0, 120)}`);

  const noRtnRef = await call("POST", `/advances/${req.data.id}/settlements`, { kind: "recovery", amount: 500, mode: "bank_transfer" });
  check("a bank recovery needs its reference", noRtnRef.status === 422, `status ${noRtnRef.status}`);
  const rec = await call("POST", `/advances/${req.data.id}/settlements`, { kind: "recovery", amount: 500, mode: "upi", reference: "RTN-SMOKE-501" });
  check("accounts record ₹500 returned: settled, nothing outstanding", rec.status === 201 && rec.data.advance.balance.state === "settled" && Number(rec.data.advance.balance.outstanding) === 0, `status ${rec.status} ${JSON.stringify(rec.data?.advance?.balance ?? rec.data).slice(0, 160)}`);
  const settledMore = await call("POST", `/advances/${req.data.id}/settlements`, { kind: "expense", amount: 1, category: "other" });
  check("a settled advance takes no more settlements", settledMore.status === 422, `status ${settledMore.status}`);
  const fe2 = (await call("GET", `/finance/entries?limit=200`)).data.items ?? [];
  const advEntries = fe2.filter((e: any) => e.source === "advance" && (e.reference === "UTR4455667788" || e.reference === "RTN-SMOKE-501"));
  const net = advEntries.reduce((s: number, e: any) => s + Number(e.total), 0);
  check(
    "finance: one driver expense for the advance and one −₹500 adjustment for the return (settled spending posts nothing)",
    advEntries.length === 2 && Math.abs(net - 1300) < 0.01 && advEntries.every((e: any) => (e.trip?.id ?? null) === (paid.data.trip?.id ?? null)),
    advEntries.map((e: any) => `${e.reference} ${e.total}`).join(" · "),
  );
  const det = await call("GET", `/advances/${req.data.id}/detail`);
  const labels = det.data.history.map((h: any) => h.label);
  check(
    "history names who did each step",
    ["Advance requested", "Payment recorded", "Settlement approved", "Settlement submitted", "Receipt acknowledged", "Query raised", "Query answered", "Money recovered"].every((l) => labels.includes(l)) &&
      det.data.history.filter((h: any) => h.label !== "Receipt acknowledged" && h.label !== "Query raised" && h.label !== "Settlement submitted").every((h: any) => h.actor === "SMS Logistics Admin"),
    labels.join(" → "),
  );
  const mine = await asDriver("GET", `/account/advances/${req.data.id}`);
  check("driver sees the settled advance, the reply, and office steps as 'Office'", mine.status === 200 && mine.data.advance.balance.state === "settled" && !!mine.data.advance.query?.reply && mine.data.history.some((h: any) => h.actor === "Office") && mine.data.history.some((h: any) => h.actor === "You"));
  const inbox = await asDriver("GET", "/notifications/inbox?limit=30");
  check("driver is notified (settlement approved, reply, recovery)", inbox.status === 200 && inbox.data.items.filter((i: any) => /ADV-/.test(`${i.title} ${i.body}`)).length >= 3, `${inbox.data.items?.length} messages`);

  // Paid on the spot (accounts), then a rejected settlement, then a type that needs no settlement.
  const spot = await call("POST", "/advances", { driverId, type: "trip", amount: 2000, payment: { paymentReference: "UTR-SPOT-778899", paymentMode: "upi" } });
  check("accounts create an advance already paid, in one step", spot.status === 201 && spot.data.status === "paid" && spot.data.paymentReference === "UTR-SPOT-778899" && Number(spot.data.balance.outstanding) === 2000, `status ${spot.status} ${spot.data.status}`);
  check("driver with a sign-in is told when an advance is paid", (await asDriver("GET", "/notifications/inbox?limit=30")).data.items.some((i: any) => i.title.startsWith("Advance paid") && i.body.includes(spot.data.code)));
  const spotAgain = await call("POST", "/advances", { driverId, type: "trip", amount: 2000, payment: { paymentReference: "UTR-SPOT-778899", paymentMode: "upi" } });
  check("the same payment cannot be recorded twice", spotAgain.status === 422, `status ${spotAgain.status}`);
  const fs1 = await asDriver("POST", `/account/advances/${spot.data.id}/settlements`, { kind: "expense", amount: 500, category: "food" });
  const fsId = fs1.data.settlements[0].id as string;
  check("rejecting a settlement needs a reason", (await call("POST", `/advances/settlements/${fsId}/reject`, { version: 1 })).status === 422);
  const fsRej = await call("POST", `/advances/settlements/${fsId}/reject`, { version: 1, reason: "No bill for this" });
  check("a rejected settlement leaves the balance as it was", fsRej.status === 200 && Number(fsRej.data.advance.balance.outstanding) === 2000 && Number(fsRej.data.advance.balance.pending) === 0, `status ${fsRej.status}`);
  const food = await call("POST", "/advances", { driverId, type: "food", amount: 200, payment: { paymentReference: "UTR-FOOD-5544", paymentMode: "cash" } });
  check("a food advance needs no settlement", food.status === 201 && food.data.balance?.state === "untracked", JSON.stringify(food.data.balance));
  check("…and takes none", (await call("POST", `/advances/${food.data.id}/settlements`, { kind: "expense", amount: 100, category: "food" })).status === 409);
  const officeView = await call("GET", `/drivers/${driverId}/account`);
  const acct2 = await asDriver("GET", "/account/advances");
  check("office preview shows the driver the same totals", officeView.status === 200 && JSON.stringify(officeView.data.totals) === JSON.stringify(acct2.data.totals), JSON.stringify(acct2.data.totals));
  await call("PUT", "/advances/settings", { limits: {}, settleFrom: settings.data.settleFrom });

  // ── Excel upload ──
  const b64 = (p: string) => readFileSync(p).toString("base64");
  const preview = await timed("POST /imports (preview)", () => call("POST", "/imports", { sheet: "bookings", fileName: "Today Booking.xlsx", contentBase64: b64(FILES.booking), dryRun: true }));
  check("re-uploading the same bookings changes nothing", preview.status === 200 && preview.data.counts.created === 0 && preview.data.counts.unchanged > 0, JSON.stringify(preview.data.counts));
  const trucks = await call("POST", "/imports", { sheet: "trucks", fileName: "MRF truck details.xlsx", contentBase64: b64(FILES.trucks), dryRun: false });
  check("truck list upload: all unchanged", trucks.status === 200 && trucks.data.counts.unchanged === 36, JSON.stringify(trucks.data.counts));
  const wrong = await call("POST", "/imports", { sheet: "indents", fileName: "MRF truck details.xlsx", contentBase64: b64(FILES.trucks), dryRun: true });
  check("wrong file for the sheet type is explained", wrong.status === 422, wrong.data?.errors?.[0]?.message ?? `status ${wrong.status}`);
  const notExcel = await call("POST", "/imports", { sheet: "bookings", fileName: "x.csv", contentBase64: Buffer.from("a,b,c").toString("base64"), dryRun: true });
  check("non-Excel file is refused", notExcel.status === 422, `status ${notExcel.status}`);

  // ── dashboard, Vehicle 360, search ──
  const dash = await timed("GET /dashboard/operations", () => call("GET", `/dashboard/operations?vendorId=${mrf.id}`));
  check("dashboard: board counts match the board", dash.status === 200 && dash.data.board.total === 36, JSON.stringify(dash.data.board.counts));
  check("dashboard: attention items link somewhere", dash.data.attention.every((a: any) => a.href.startsWith("/")), dash.data.attention.map((a: any) => a.key).join(","));
  check("dashboard: advance paid today is counted", dash.data.advances.paidToday >= 1, JSON.stringify(dash.data.advances));
  const v360 = await timed("GET /vehicles/:id/overview", () => call("GET", `/vehicles/${free.vehicleId}/overview`));
  check("vehicle overview: board row, month money, timeline", v360.status === 200 && v360.data.board?.vehicleId === free.vehicleId && !!v360.data.month && v360.data.timeline.length > 0, `status ${v360.status} timeline ${v360.data.timeline?.length}`);
  check("vehicle overview: completed load shows in the timeline", v360.data.timeline.some((t: any) => t.title.startsWith("Trip completed")));
  check("vehicle overview: missing documents flagged", v360.data.attention.some((a: any) => a.key === "docs_missing"));
  const sTrip = await call("GET", `/search?q=${encodeURIComponent("SMOKE-1")}`);
  check("search finds a trip by LR", sTrip.data.some((r: any) => r.type === "trip" && r.id === trip.id), JSON.stringify(sTrip.data).slice(0, 120));

  // ── rate card ──
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("June FG");
  ws.addRow(["FG FREIGHT FRAMEWORK"]);
  ws.addRow(["Cluster", "Source", "Destination", "Transit Time (days)", "Vehicle Type", "Jun'26 Total Freight", "Loading", "Unloading", "Net freight June", "Market Freight"]);
  ws.addRow(["S1", "AKM", "SALEM FDC", 1, "32ft MA", 21000, 1150, 2000, 17850, 19000]);
  ws.addRow(["S1", "TCR", "KRISHNAGIRI ISO", 1, "32ft MA", 26500, 1300, 2150, 23050, 24000]);
  ws.addRow(["S2", "", "CHENNAI", 1, "32ft MA", "", "", "", "", ""]);
  const rateFile = Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
  const mrfCustomer = (await call("GET", "/customers?limit=50")).data.items.find((c: any) => c.name === "MRF");
  const ratePreview = await call("POST", "/imports", { sheet: "rates", fileName: "June FG Freight.xlsx", contentBase64: rateFile, dryRun: true, customerId: mrfCustomer.id });
  check("rate sheet preview: 2 lanes, 1 bad row, month from heading", ratePreview.status === 200 && ratePreview.data.counts.created === 2 && ratePreview.data.counts.skipped === 1 && ratePreview.data.rows[0].message.includes("2026-06-01"), JSON.stringify(ratePreview.data.counts ?? ratePreview.data).slice(0, 160));
  const rateSave = await call("POST", "/imports", { sheet: "rates", fileName: "June FG Freight.xlsx", contentBase64: rateFile, dryRun: false, customerId: mrfCustomer.id });
  const rateAgain = await call("POST", "/imports", { sheet: "rates", fileName: "June FG Freight.xlsx", contentBase64: rateFile, dryRun: true, customerId: mrfCustomer.id });
  check("rate sheet saved, re-upload changes nothing", rateSave.data.counts.created === 2 && rateAgain.data.counts.unchanged === 2, JSON.stringify(rateAgain.data.counts));
  const look = await call("GET", `/rates/lookup?origin=${encodeURIComponent("PERAMBALUR TCR")}&destination=${encodeURIComponent("KRISHNAGIRI ISO")}&customerId=${mrfCustomer.id}&on=2026-10-05`);
  check("lookup: PERAMBALUR TCR matches the TCR rate", look.status === 200 && look.data?.freight === "26500.00" && look.data?.netFreight === "23050.00", JSON.stringify(look.data).slice(0, 120));
  const dupRate = await call("POST", "/rates", { customerId: mrfCustomer.id, origin: "akm", destination: "salem fdc", vehicleType: "32FT MA", effectiveFrom: "2026-06-01", freight: 1 });
  check("the same lane and date cannot be added twice", dupRate.status === 409, `status ${dupRate.status}`);

  // A rate that disagrees with a real booking this month → the freight check flags it.
  // Trips from the October sheets only: this run's own trips are dated today.
  const octTrips = (await call("GET", "/trips?view=history&limit=100")).data.items.filter((t: any) => t.incomeAmount && t.status === "completed" && String(t.plannedDepartureAt ?? "").startsWith("2026-10"));
  const target = octTrips[0];
  const newRate = await call("POST", "/rates", { customerId: null, origin: target.origin.name, destination: target.destination.name, effectiveFrom: "2026-10-01", freight: Number(target.incomeAmount) + 1000, loading: 1000, unloading: 1500 });
  check("add a lane rate", newRate.status === 201, `status ${newRate.status} ${JSON.stringify(newRate.data).slice(0, 120)}`);
  const fc = await timed("GET /rates/check", () => call("GET", "/rates/check?month=2026-10"));
  const flagged = fc.data.items.find((i: any) => i.tripId === target.id);
  check("freight check flags the trip below its rate", fc.status === 200 && flagged?.issue === "below_rate" && Number(flagged.difference) === -1000, JSON.stringify(flagged ?? fc.data).slice(0, 160));
  // The dashboard warns about this month's differences (the sheets' trips are October's; this run's are today's).
  const thisMonth = (await import("@vms/domain")).todayIn("Asia/Kolkata").slice(0, 7);
  const fcNow = await call("GET", `/rates/check?month=${thisMonth}`);
  const differences = fcNow.data.items.filter((i: any) => i.issue !== "no_rate").length;
  const dash2 = await call("GET", "/dashboard/operations");
  const warning = dash2.data.attention.find((a: any) => a.key === "freight");
  check("dashboard warns about this month's rate-card differences", differences ? warning?.count === differences : !warning, `${thisMonth}: ${differences} differences, warning ${JSON.stringify(warning?.count ?? null)}`);

  // Loading a free truck with no freight takes the rate card's.
  const board2 = (await call("GET", "/board")).data.rows.find((r: any) => r.status === "available" && r.driver && r.vehicleId !== free.vehicleId);
  const load2 = await call("POST", "/board/load", { vehicleId: board2.vehicleId, customerId: mrfCustomer.id, origin: "MRF TCR", destination: "KRISHNAGIRI ISO" });
  check("a load without freight takes the rate card's freight", load2.status === 201 && load2.data.rateAmount === "26500.00", `status ${load2.status} rate ${load2.data.rateAmount}`);
  const rateList = await call("GET", "/rates?on=2026-10-08");
  check("rates in force list", rateList.status === 200 && rateList.data.items?.length === 3 && rateList.data.nextCursor === null, `${rateList.data.items?.length} rates`);

  // ── driver month-end ──
  // The advance above was requested and paid today: it belongs to the month it was paid.
  const paidMonth = String(paid.data.paidOn).slice(0, 7);
  const me = await timed("GET /drivers/month-end", () => call("GET", `/drivers/month-end?month=${paidMonth}`));
  const meRow = me.data.rows?.find((r: any) => r.driver.id === driverId);
  check("month-end: one row per active driver, totals add up", me.status === 200 && me.data.rows.length > 0 && Math.abs(me.data.rows.reduce((t: number, r: any) => t + Number(r.advanceTotal), 0) - Number(me.data.totals.advanceTotal)) < 0.01, `${me.data.rows?.length} drivers · ₹${me.data.totals?.advanceTotal}`);
  check("month-end: the paid unloading advance is in the driver's row", Number(meRow?.advances?.unloading) === 1800 && meRow?.bankOnFile === true, JSON.stringify(meRow?.advances));
  const st = await call("GET", `/drivers/${driverId}/statement?month=${paidMonth}`);
  check("driver statement: trips, advances and history", st.status === 200 && st.data.trips.length >= 1 && st.data.advances.some((a: any) => a.code === req.data.code) && st.data.history.length >= 1, `trips ${st.data.trips?.length} advances ${st.data.advances?.length}`);
  const url = new URL("http://localhost/api/v1/drivers/month-end/export?month=2026-10");
  const xl = await dispatch(new Request(url, { headers: { authorization: `Bearer ${token}` } }), ["drivers", "month-end", "export"]);
  const xlBuf = Buffer.from(await xl.arrayBuffer());
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(xlBuf as unknown as ArrayBuffer);
  check("month-end Excel: Driver totals + Advances sheets", xl.status === 200 && book.worksheets.map((w) => w.name).join(",") === "Driver totals,Advances" && book.getWorksheet("Advances")!.rowCount > 40, `${xl.status} ${book.worksheets.map((w) => `${w.name}:${w.rowCount}`).join(" ")}`);

  // ── Excel in their sheet formats ──
  const sheet = async (path: string) => {
    const u = new URL(`http://localhost/api/v1${path}`);
    const res = await dispatch(new Request(u, { headers: { authorization: `Bearer ${token}` } }), u.pathname.replace(/^\/api\/v1\//, "").split("/"));
    const b = new ExcelJS.Workbook();
    if (res.status === 200) await b.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    return { status: res.status, ws: b.worksheets[0] };
  };
  const bk = await timed("GET /exports/booking", () => sheet("/exports/booking?from=2026-10-01&to=2026-10-31"));
  const hdr = (bk.ws?.getRow(1).values as unknown[] | undefined)?.slice(1) ?? [];
  check("Today Booking export: their 59 columns, one row per trip", bk.status === 200 && hdr.length === 59 && hdr[0] === "Date" && hdr[58] === "Invoice Date" && bk.ws!.rowCount > 49, `${bk.status} cols ${hdr.length} rows ${bk.ws?.rowCount}`);
  const lrCol = hdr.indexOf("LR NO") + 1;
  const row24319 = (() => { let f: { getCell: (n: number) => { value: unknown } } | undefined; bk.ws?.eachRow((r) => { if (String(r.getCell(lrCol).value) === "24319") f = r; }); return f; })();
  const val = (name: string) => row24319?.getCell(hdr.indexOf(name) + 1).value;
  check("booking row: freight, advance and charges back in their columns", Number(val("Freight Amount")) > 0 && Number(val("Trip Advance")) === 1500 && val("Vendor Name") === "SMS LOGISTICS" && typeof val("Margin") === "number", JSON.stringify({ f: val("Freight Amount"), a: val("Trip Advance"), v: val("Vendor Name"), m: val("Margin"), c: val("Commssion") }));
  const ind = await sheet("/exports/indent?from=2026-10-01&to=2026-10-31");
  check("Indent export: their 8 columns", ind.status === 200 && (ind.ws!.getRow(1).values as unknown[]).slice(1).join("|") === "INDENT DATE|TYPE|ORIGIN|DESTINATION|VEHICLE NO|DRIVER NAME|MOBILE NUMBER|STATUS", `${ind.status} rows ${ind.ws?.rowCount}`);
  const ab = await sheet("/exports/advances?from=2026-10-01&to=2026-10-31");
  let leading = false;
  ab.ws?.eachRow((r) => { if (String(r.getCell(16).value).startsWith("0324")) leading = true; });
  check("Advance book export: AppSheet columns, account number keeps its leading zero", ab.status === 200 && (ab.ws!.getRow(1).values as unknown[])[2] === "Advance ID" && leading, `${ab.status} rows ${ab.ws?.rowCount}`);
  const bad = await sheet("/exports/booking?from=2026-10-31&to=2026-10-01");
  check("export with dates the wrong way round is refused", bad.status === 422, `status ${bad.status}`);

  // ── fuel entry ──
  const rowsNow = (await call("GET", "/board")).data.rows;
  const moving = rowsNow.find((r: any) => r.status === "in_transit");
  const filledAt = new Date(Date.now() - 30 * 60_000).toISOString();
  const fill = await call("POST", "/fuel/transactions", { vehicleId: moving.vehicleId, filledAt, litres: "180.00", pricePerLitre: "92.40", billNumber: "SMOKE-BILL-1", stationName: "IOCL Krishnagiri" });
  check("record diesel on a truck in transit, linked to its trip", fill.status === 201 && fill.data.tripId === moving.trip.id, `status ${fill.status} trip ${fill.data.tripId} vs ${moving.trip.id} ${JSON.stringify(fill.data).slice(0, 120)}`);
  const twin = await call("POST", "/fuel/transactions", { vehicleId: moving.vehicleId, filledAt, litres: "180.00", pricePerLitre: "92.40" });
  check("the same fill again is caught", twin.status === 409, `status ${twin.status} ${twin.data?.detail ?? ""}`);
  const second = await call("POST", "/fuel/transactions", { vehicleId: moving.vehicleId, filledAt, litres: "180.00", pricePerLitre: "92.40", allowDuplicate: true });
  check("a confirmed separate fill is saved", second.status === 201, `status ${second.status}`);
  const sameBill = await call("POST", "/fuel/transactions", { vehicleId: moving.vehicleId, filledAt: new Date().toISOString(), litres: "50.00", pricePerLitre: "92.40", billNumber: "SMOKE-BILL-1" });
  check("a bill number cannot be used twice", sameBill.status === 422, `status ${sameBill.status}`);
  const bk2 = await sheet(`/exports/booking?from=2026-10-01&to=2026-10-31`);
  const h2 = (bk2.ws!.getRow(1).values as unknown[]).slice(1);
  let litresOnTrip: unknown = null;
  bk2.ws!.eachRow((r) => { if (String(r.getCell(h2.indexOf("LR NO") + 1).value) === String(moving.trip.lrNumber)) litresOnTrip = r.getCell(h2.indexOf("Diesel Liters") + 1).value; });
  check("diesel appears in the trip's Today Booking row", Number(litresOnTrip) === 360, `litres ${litresOnTrip} for LR ${moving.trip.lrNumber}`);

  // ── fleet list: filters, search, default driver vs trip driver ──
  const allVehicles = (await call("GET", "/vehicles?limit=200")).data.items as any[];
  const vstats = (await call("GET", "/vehicles/stats")).data;
  const onTrip = (await call("GET", "/vehicles?status=on_trip&limit=200")).data.items as any[];
  check("fleet list: on-trip filter matches running + idle", onTrip.length === (vstats.byStatus.running ?? 0) + (vstats.byStatus.idle ?? 0) && onTrip.every((v) => v.displayStatus === "running" || v.displayStatus === "idle"), `${onTrip.length} on trip`);
  check("fleet list: on-trip vehicles carry their current trip", onTrip.every((v) => !!v.currentTrip?.code), onTrip.filter((v) => !v.currentTrip).map((v) => v.registrationNumber).join(","));
  const withDriver = (await call("GET", "/vehicles?driver=with&limit=200")).data.items as any[];
  const noDriver = (await call("GET", "/vehicles?driver=without&limit=200")).data.items as any[];
  check("fleet list: driver filter splits the fleet", withDriver.every((v) => v.driver) && noDriver.every((v) => !v.driver) && withDriver.length + noDriver.length === allVehicles.length, `${withDriver.length} + ${noDriver.length} of ${allVehicles.length}`);
  const gpsNo = (await call("GET", "/vehicles?gps=no&limit=200")).data.items as any[];
  check("fleet list: GPS filter", gpsNo.every((v) => !v.hasGps), `${gpsNo.length} without GPS`);
  const docsOk = (await call("GET", "/vehicles?docs=ok&limit=200")).data.items as any[];
  const docsExpired = (await call("GET", "/vehicles?docs=expired&limit=200")).data.items as any[];
  check("fleet list: documents filter agrees with the badges", docsOk.every((v) => !v.documentAlerts.expired && !v.documentAlerts.expiringSoon) && docsExpired.every((v) => v.documentAlerts.expired > 0), `${docsOk.length} ok · ${docsExpired.length} expired`);
  const typed = (await call("GET", "/vehicles?search=container&limit=200")).data.items as any[];
  check("fleet search by vehicle type", typed.every((v) => v.vehicleType === "container" || /container/i.test(`${v.make} ${v.model}`)), `${typed.length} containers`);

  // Vehicle → default driver → change driver → trip → Vehicle 360
  const pick = (await call("GET", "/board")).data.rows.find((r: any) => r.status === "available" && r.driver && r.vehicleId !== free.vehicleId);
  const byDriver = (await call("GET", `/vehicles?search=${encodeURIComponent(pick.driver.name)}&limit=200`)).data.items as any[];
  check("fleet search by driver name", byDriver.some((v) => v.id === pick.vehicleId), `${byDriver.length} for "${pick.driver.name}"`);
  const loadPick = await call("POST", "/board/load", { vehicleId: pick.vehicleId, origin: "MRF TCR", destination: "SALEM FDC", lrNumber: "SMOKE-DRV" });
  check("trip created for the default driver", loadPick.status === 201 && loadPick.data.driver?.id === pick.driver.id, `status ${loadPick.status}`);
  // First free driver of the fleet the vehicle can take (some imported licences may have lapsed).
  let spare: any = null;
  let swap: any = null;
  const candidates = ((await call("GET", `/drivers?vendorId=${pick.vendorId}&status=active&limit=200`)).data.items as any[]).filter((d) => d.id !== pick.driver.id);
  for (const d of candidates.sort((a, b) => Number(!!a.vehicle) - Number(!!b.vehicle))) {
    swap = await call("POST", `/vehicles/${pick.vehicleId}/driver`, { driverId: d.id, reason: "Smoke: driver change" });
    if (swap.status === 200) {
      spare = d;
      break;
    }
  }
  check("change the default driver while a trip is open", swap?.status === 200 && swap.data.driver?.id === spare.id, `status ${swap?.status} ${JSON.stringify(swap?.data ?? "no spare driver").slice(0, 140)}`);
  const listed = ((await call("GET", `/vehicles?search=${encodeURIComponent(pick.registrationNumber)}`)).data.items as any[]).find((v) => v.id === pick.vehicleId);
  check("list shows the new default driver and the trip's own driver", listed?.driver?.id === spare?.id && listed?.currentTrip?.lrNumber === "SMOKE-DRV" && listed?.currentTrip?.driver?.id === pick.driver.id, JSON.stringify({ d: listed?.driver?.name, t: listed?.currentTrip }));
  const v360b = await call("GET", `/vehicles/${pick.vehicleId}/overview`);
  check("Vehicle 360 still shows the trip and its driver", v360b.status === 200 && v360b.data.board?.trip?.lrNumber === "SMOKE-DRV" && v360b.data.board?.driver?.id === pick.driver.id, `status ${v360b.status}`);

  // ── Excel import wizard ──
  {
    const fetchFile = async (method: string, path: string, body: unknown) => {
      const u = new URL(`http://localhost/api/v1${path}`);
      const res = await dispatch(
        new Request(u, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-forwarded-for": "10.0.0.1" }, body: JSON.stringify(body) }),
        u.pathname.replace(/^\/api\/v1\//, "").split("/"),
      );
      return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()) };
    };
    const xlsxB64 = async (rows: (string | number | Date | null)[][]) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Data");
      for (const r of rows) ws.addRow(r);
      return Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
    };
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const ins = await call("POST", "/imports/inspect", { fileName: "Today Booking.xlsx", contentBase64: b64(FILES.booking) });
    const bSheet = ins.data.sheets?.[0];
    check("wizard inspect: Today Booking recognised, columns and samples listed", ins.status === 200 && bSheet?.suggestion.dataset === "bookings" && bSheet.columns.length >= 50 && bSheet.sample.length > 0 && "vehicleno" in bSheet.suggestion.mapping, `${ins.status} ${bSheet?.suggestion.dataset} ${bSheet?.columns.length} cols`);
    const insI = await call("POST", "/imports/inspect", { fileName: "Indent Sheet.xlsx", contentBase64: b64(FILES.indent) });
    const insT = await call("POST", "/imports/inspect", { fileName: "MRF truck details.xlsx", contentBase64: b64(FILES.trucks) });
    const indentAlone = await call("POST", "/imports/run", { fileName: "Indent Sheet.xlsx", contentBase64: b64(FILES.indent), sheetName: insI.data.sheets[0].name, dataset: "indents", mapping: insI.data.sheets[0].suggestion.mapping, mode: "validate" });
    check("an Indent sheet imported on its own does not repeat loads already booked", indentAlone.status === 200 && indentAlone.data.counts.created === 0, JSON.stringify(indentAlone.data.counts));
    check("wizard inspect: indent sheet and truck list recognised", insI.data.sheets?.[0]?.suggestion.dataset === "indents" && insT.data.sheets?.[0]?.suggestion.dataset === "trucks", `${insI.data.sheets?.[0]?.suggestion.dataset} / ${insT.data.sheets?.[0]?.suggestion.dataset}`);
    const runReq = { fileName: "Today Booking.xlsx", contentBase64: b64(FILES.booking), sheetName: bSheet.name, dataset: "bookings", mapping: bSheet.suggestion.mapping };
    const val = await timed("POST /imports/run (validate bookings)", () => call("POST", "/imports/run", { ...runReq, mode: "validate" }));
    check("wizard validate: an already-imported booking sheet adds no new rows", val.status === 200 && val.data.status === "preview" && val.data.counts.total === bSheet.rowCount && val.data.counts.created === 0 && val.data.counts.unchanged + val.data.counts.updated > 0, JSON.stringify(val.data.counts ?? val.data));
    const noReq = await call("POST", "/imports/run", { ...runReq, mapping: { lrno: bSheet.suggestion.mapping.lrno }, mode: "validate" });
    check("wizard: unmapped required fields are named", noReq.status === 200 && noReq.data.missingRequired.includes("Vehicle number") && noReq.data.counts.total === 0, JSON.stringify(noReq.data.missingRequired));
    const unconfirmed = await call("POST", "/imports/run", { ...runReq, mode: "commit" });
    check("wizard: commit needs explicit confirmation", unconfirmed.status === 422, `status ${unconfirmed.status}`);
    const xls = await call("POST", "/imports/inspect", { fileName: "old.xls", contentBase64: Buffer.from("d0cf11e0a1b11ae1000000000000", "hex").toString("base64") });
    check("wizard: old .xls is refused with Save-As advice", xls.status === 422 && /Save As/.test(JSON.stringify(xls.data)), `status ${xls.status}`);

    // Diesel fills from an Excel sheet: one good row, the same row again, an unknown truck.
    const truck = (await call("GET", "/vehicles?limit=1&status=available")).data.items?.[0] ?? (await call("GET", "/vehicles?limit=1")).data.items[0];
    const fuelB64 = await xlsxB64([
      ["Truck No", "Bill Date", "Diesel Ltrs", "Amount", "KM Reading", "Bill No"],
      [truck.registrationNumber, today, 210, 19404, 152340, "XL-FUEL-1"],
      [truck.registrationNumber, today, 210, 19404, 152340, "XL-FUEL-1"],
      ["TN00XX0000", today, 100, 9200, null, "XL-FUEL-2"],
    ]);
    const fIns = await call("POST", "/imports/inspect", { fileName: "diesel.xlsx", contentBase64: fuelB64 });
    const fs0 = fIns.data.sheets[0];
    check("wizard inspect: a diesel sheet maps to fuel fills", fs0.suggestion.dataset === "fuel" && ["vehicle", "date", "litres", "totalcost", "odometer", "billno"].every((k) => k in fs0.suggestion.mapping), JSON.stringify(fs0.suggestion));
    const fReq = { fileName: "diesel.xlsx", contentBase64: fuelB64, sheetName: fs0.name, dataset: "fuel", mapping: fs0.suggestion.mapping };
    const fVal = await call("POST", "/imports/run", { ...fReq, mode: "validate" });
    check("wizard validate fuel: 1 new · 1 duplicate · 1 invalid (unknown truck)", fVal.data.counts?.created === 1 && fVal.data.counts.duplicate === 1 && fVal.data.counts.invalid === 1, JSON.stringify(fVal.data.rows));
    const before = (await call("GET", "/fuel/transactions?limit=200")).data.items.length;
    const afterVal = (await call("GET", "/fuel/transactions?limit=200")).data.items.length;
    check("wizard: validate (preview only) saves nothing", before === afterVal, `${before} → ${afterVal}`);
    const fCommit = await call("POST", "/imports/run", { ...fReq, mode: "commit", confirm: true });
    const saved = (await call("GET", "/fuel/transactions?limit=200")).data.items;
    check("wizard commit fuel: the fill is saved and the run is logged", fCommit.data.status === "success" && fCommit.data.counts.created === 1 && !!fCommit.data.runId && saved.some((x: any) => x.billNumber === "XL-FUEL-1" && x.odometerKm), JSON.stringify(fCommit.data.counts));
    const fRetry = await call("POST", "/imports/run", { ...fReq, mode: "commit", confirm: true });
    check("wizard: re-importing the same file adds nothing", fRetry.data.counts?.created === 0 && fRetry.data.counts.unchanged === 1 && (await call("GET", "/fuel/transactions?limit=200")).data.items.length === saved.length, JSON.stringify(fRetry.data.counts));
    const fOne = await call("POST", "/imports/run", { ...fReq, rows: [4], mode: "validate" });
    check("wizard: selected rows only", fOne.data.counts?.total === 1 && fOne.data.rows[0].row === 4, JSON.stringify(fOne.data.counts));
    const rep = await fetchFile("POST", "/imports/report", { ...fReq, mode: "validate" });
    const repBook = new ExcelJS.Workbook();
    await repBook.xlsx.load(rep.buffer as unknown as ArrayBuffer);
    const toFix = repBook.getWorksheet("Rows to fix");
    check("wizard validation report: rows to fix with reasons", rep.status === 200 && !!toFix && toFix.rowCount === 3 && String(toFix.getRow(3).getCell(3).value).includes("not in VMS"), `${rep.status} rows ${toFix?.rowCount}`);

    // Expenses: toll and parking match categories; an unknown category is refused, not guessed.
    const expB64 = await xlsxB64([
      ["Date", "Vehicle No", "Expense Type", "Amount", "Remarks"],
      [today, truck.registrationNumber, "Toll", 455, "Krishnagiri plaza"],
      [today, truck.registrationNumber, "Parking", 120, "Hosur yard"],
      [today, truck.registrationNumber, "Flowers", 50, "Pooja"],
    ]);
    const eIns = await call("POST", "/imports/inspect", { fileName: "expenses.xlsx", contentBase64: expB64 });
    const es0 = eIns.data.sheets[0];
    const eReq = { fileName: "expenses.xlsx", contentBase64: expB64, sheetName: es0.name, dataset: "expenses", mapping: es0.suggestion.mapping };
    check("wizard inspect: an expense sheet maps to expenses", es0.suggestion.dataset === "expenses", JSON.stringify(es0.suggestion));
    const eCommit = await call("POST", "/imports/run", { ...eReq, mode: "commit", confirm: true });
    const unknownRow = eCommit.data.rows?.find((r: any) => r.row === 4);
    check("wizard commit expenses: 2 posted, unknown category refused with the list", eCommit.data.counts?.created === 2 && unknownRow?.outcome === "invalid" && /Toll/.test(unknownRow.message), JSON.stringify(eCommit.data.counts));
    const tollEntries = (await call("GET", `/finance/entries?limit=100&vehicleId=${truck.id}`)).data.items.filter((e: any) => e.description === "Krishnagiri plaza");
    check("wizard: imported toll is a posted expense on the vehicle", tollEntries.length === 1 && tollEntries[0].status === "posted" && tollEntries[0].category.code === "toll", JSON.stringify(tollEntries.map((e: any) => e.status)));
    const eRetry = await call("POST", "/imports/run", { ...eReq, mode: "commit", confirm: true });
    check("wizard: retrying the expense import does not duplicate", eRetry.data.counts?.created === 0 && eRetry.data.counts.unchanged === 2, JSON.stringify(eRetry.data.counts));
    const runs = await call("GET", "/imports");
    check("wizard: import history lists status, user and counts", runs.data.items.some((r: any) => r.dataset === "expenses" && r.status === "success" && r.importedBy && r.counts.created === 2), JSON.stringify(runs.data.items?.slice(0, 2)));

    // ── import engine: identity by LR, changes vs conflicts, review before create, fingerprint, saved mapping, undo ──
    {
      const src = new ExcelJS.Workbook();
      await src.xlsx.load(readFileSync(FILES.booking) as unknown as ArrayBuffer);
      const ws = src.worksheets[0]!;
      const headerRow = ws.getRow(1);
      const colOf = (name: string) => {
        let at = -1;
        headerRow.eachCell((c, i) => {
          if (String(c.value ?? "").replace(/\s+/g, " ").trim().toLowerCase() === name.toLowerCase()) at = i;
        });
        return at;
      };
      const C = { date: colOf("Date"), tripNo: colOf("Trip No"), lr: colOf("LR NO"), ship: colOf("Shipment ID"), veh: colOf("Vehicle No."), freight: colOf("Freight Amount"), mobile: colOf("Mobile No.") };
      const cellText = (r: number, c: number) => {
        const v = ws.getRow(r).getCell(c).value as any;
        return String(v && typeof v === "object" && "result" in v ? v.result : (v ?? "")).trim();
      };
      // Pick rows by what VMS has: a trip still under way (freight not posted yet) and a completed one.
      let running = 0;
      let completed = 0;
      let plain = 0;
      for (let r = 2; r <= ws.rowCount && !(running && completed && plain); r++) {
        const lr = cellText(r, C.lr);
        if (!lr || /^n\/?a$/i.test(lr) || !Number(cellText(r, C.freight))) continue;
        const t = (await call("GET", `/trips?view=all&search=${encodeURIComponent(lr)}&limit=5`)).data.items?.find((x: any) => x.lrNumber === lr);
        if (!t) continue;
        if (!running && ["running", "dispatched", "arrived"].includes(t.status)) running = r;
        else if (!completed && t.status === "completed") completed = r;
        else if (!plain) plain = r;
      }
      check("revised-file test: rows found (under way, completed, plain)", !!(running && completed && plain), JSON.stringify({ running, completed, plain }));
      const setCell = (r: number, c: number, v: string | number) => {
        ws.getRow(r).getCell(c).value = v;
      };
      const lrRunning = cellText(running, C.lr);
      const newFreight = Math.round(Number(cellText(running, C.freight))) + 1000;
      setCell(running, C.freight, newFreight);
      setCell(completed, C.freight, Math.round(Number(cellText(completed, C.freight))) + 500);
      setCell(plain, C.tripNo, 999);
      // A booking for a truck VMS has never seen.
      const extra = ws.getRow(ws.rowCount + 1);
      ws.getRow(running).eachCell({ includeEmpty: true }, (c, i) => {
        extra.getCell(i).value = (c.value && typeof c.value === "object" && "result" in (c.value as any) ? (c.value as any).result : c.value) as any;
      });
      extra.getCell(C.lr).value = "SMOKE-LR-1";
      extra.getCell(C.ship).value = "SMOKE-SHIP-1";
      extra.getCell(C.veh).value = "TN99ZZ9999";
      extra.getCell(C.mobile).value = 9000000099;
      extra.getCell(C.tripNo).value = 998;
      extra.commit();
      const revised = Buffer.from(await src.xlsx.writeBuffer()).toString("base64");
      // This run makes more imports in a minute than the per-user limit (10) allows a person: start a fresh count.
      await (await mongoClient()).db(process.env.MONGODB_DB).collection("rate_limits").deleteMany({});
      const rIns = await call("POST", "/imports/inspect", { fileName: "Today Booking (revised).xlsx", contentBase64: revised });
      const rs = rIns.data.sheets[0];
      const rReq = { fileName: "Today Booking (revised).xlsx", contentBase64: revised, sheetName: rs.name, dataset: "bookings", mapping: rs.suggestion.mapping };
      const outcomeOf = (res: any, row: number) => res.data?.rows?.find((x: any) => x.row === row);
      const v1 = await call("POST", "/imports/run", { ...rReq, mode: "validate" });
      if (!Array.isArray(v1.data?.rows)) console.log("revised booking validate answered", v1.status, JSON.stringify(v1.data).slice(0, 400));
      check("revised booking: a changed freight on a trip under way is 'changed'", outcomeOf(v1, running)?.outcome === "changed", JSON.stringify(outcomeOf(v1, running)));
      check("revised booking: a freight already posted to finance is a conflict, not applied", outcomeOf(v1, completed)?.outcome === "conflict" && /already posted/.test(outcomeOf(v1, completed).message), JSON.stringify(outcomeOf(v1, completed)));
      check("revised booking: a renumbered row is recognised by its LR (no duplicate trip)", outcomeOf(v1, plain)?.outcome === "unchanged", JSON.stringify(outcomeOf(v1, plain)));
      check(
        "revised booking: an unknown truck needs review; nothing is created without permission",
        outcomeOf(v1, extra.number)?.outcome === "review" && v1.data.newRecords.vehicles.includes("TN99ZZ9999") && v1.data.counts.created === 0,
        JSON.stringify({ row: outcomeOf(v1, extra.number), nr: v1.data.newRecords }),
      );
      check("revised booking: rows keep their own dates (period from the file)", v1.data.period?.from === "2026-10-01" && v1.data.period?.to === "2026-10-06", JSON.stringify(v1.data.period));
      const c1 = await call("POST", "/imports/run", { ...rReq, mode: "commit", confirm: true });
      const tripA = (await call("GET", `/trips?view=all&search=${encodeURIComponent(lrRunning)}&limit=5`)).data.items.find((x: any) => x.lrNumber === lrRunning);
      check("commit without 'apply changes': the trip keeps its freight", c1.data.status === "success" && Number(tripA.incomeAmount) !== newFreight, `${c1.data.status} ${tripA?.incomeAmount}`);
      const b1 = await call("GET", `/imports/${c1.data.runId}`);
      check("the batch keeps the rows it did not apply for review", b1.status === 200 && b1.data.issues.length >= 3 && b1.data.issues.some((x: any) => x.outcome === "conflict"), `${b1.status} ${b1.data.issues?.length}`);
      const v2 = await call("POST", "/imports/run", { ...rReq, mode: "validate" });
      check("the same file again: recognised by its fingerprint", !!v2.data.previousImport && v2.data.previousImport.runId === c1.data.runId && v2.data.fileHash === c1.data.fileHash, JSON.stringify(v2.data.previousImport));
      const rIns2 = await call("POST", "/imports/inspect", { fileName: "Today Booking (revised).xlsx", contentBase64: revised });
      check("the column mapping is saved for this sheet layout", rIns2.data.sheets[0].suggestion.saved === true && rIns2.data.sheets[0].suggestion.dataset === "bookings");
      const c2 = await call("POST", "/imports/run", { ...rReq, mode: "commit", confirm: true, applyChanges: true, allowNew: true });
      const tripA2 = (await call("GET", `/trips?view=all&search=${encodeURIComponent(lrRunning)}&limit=5`)).data.items.find((x: any) => x.lrNumber === lrRunning);
      const tripD = (await call("GET", `/trips?view=all&search=SMOKE-LR-1&limit=5`)).data.items.find((x: any) => x.lrNumber === "SMOKE-LR-1");
      check(
        "with 'apply changes' and 'create new': freight updated, new truck's trip created, conflict still not applied",
        Number(tripA2.incomeAmount) === newFreight && !!tripD && outcomeOf(c2, running)?.outcome === "updated" && outcomeOf(c2, completed)?.outcome === "conflict" && outcomeOf(c2, extra.number)?.outcome === "created",
        JSON.stringify({ a: tripA2?.incomeAmount, d: !!tripD, counts: c2.data.counts }),
      );
      const c3 = await call("POST", "/imports/run", { ...rReq, mode: "validate", applyChanges: true, allowNew: true });
      check("importing it once more changes nothing", c3.data.counts.created === 0 && c3.data.counts.updated === 0 && outcomeOf(c3, extra.number)?.outcome === "unchanged", JSON.stringify(c3.data.counts));

      // Undo the batch that created the new truck's trip.
      const b2 = await call("GET", `/imports/${c2.data.runId}`);
      check("undo plan: the new trip can be withdrawn; the applied change stays", b2.data.undo.reversible === true && b2.data.undo.trips === 1 && b2.data.undo.keptChanges >= 1, JSON.stringify(b2.data.undo));
      check("undo needs a reason", (await call("POST", `/imports/${c2.data.runId}/reverse`, { reason: "", confirm: true })).status === 422);
      const fin0 = (await call("GET", `/finance/entries?limit=200&tripId=${tripD.id}`)).data.items as any[];
      const undo = await call("POST", `/imports/${c2.data.runId}/reverse`, { reason: "Smoke test: wrong file", confirm: true });
      const goneTrip = (await call("GET", `/trips?view=all&search=SMOKE-LR-1&limit=5`)).data.items.find((x: any) => x.lrNumber === "SMOKE-LR-1");
      const fin1 = (await call("GET", `/finance/entries?limit=200&tripId=${tripD.id}`)).data.items as any[];
      const net = fin1.reduce((t, e) => t + Number(e.total), 0);
      check(
        "undo: trip withdrawn, its postings reversed (net ₹0), the batch marked undone",
        undo.status === 200 && undo.data.status === "reversed" && !goneTrip && fin0.length > 0 && Math.abs(net) < 0.01,
        `status ${undo.status} ${JSON.stringify({ before: fin0.length, after: fin1.length, net })}`,
      );
      const vehiclesAfter = (await call("GET", "/vehicles?search=TN99ZZ9999&limit=5")).data.items;
      check("undo: the truck it created is withdrawn too", vehiclesAfter.length === 0, `${vehiclesAfter.length}`);
      check("undo twice is refused", (await call("POST", `/imports/${c2.data.runId}/reverse`, { reason: "again", confirm: true })).status === 409);
    }

    // ── truck list never undoes a driver change made in VMS ──
    {
      const tw = new ExcelJS.Workbook();
      await tw.xlsx.load(readFileSync(FILES.trucks) as unknown as ArrayBuffer);
      const reg0 = String(tw.worksheets[0]!.getRow(2).getCell(2).value).trim();
      const veh = (await call("GET", `/vehicles?search=${reg0}&limit=5`)).data.items.find((v: any) => v.registrationNumber === reg0);
      const drivers = (await call("GET", "/drivers?limit=200&status=active")).data.items as any[];
      const spare = drivers.find((d) => !d.vehicle && d.vendor?.id === veh?.vendor?.id && d.id !== veh?.driver?.id);
      if (veh && spare) {
        const ch = await call("POST", `/vehicles/${veh.id}/driver`, { driverId: spare.id, reason: "Smoke: changed in VMS" });
        const tIns = await call("POST", "/imports/inspect", { fileName: "MRF truck details.xlsx", contentBase64: b64(FILES.trucks) });
        const ts = tIns.data.sheets[0];
        const tc = await call("POST", "/imports/run", { fileName: "MRF truck details.xlsx", contentBase64: b64(FILES.trucks), sheetName: ts.name, dataset: "trucks", mapping: ts.suggestion.mapping, mode: "commit", confirm: true });
        const row2 = tc.data.rows.find((x: any) => x.row === 2);
        const after = (await call("GET", `/vehicles?search=${reg0}&limit=5`)).data.items.find((v: any) => v.registrationNumber === reg0);
        check("truck list after a driver change in VMS: conflict, the VMS driver stays", ch.status === 200 && row2?.outcome === "conflict" && after?.driver?.id === spare.id, JSON.stringify({ ch: ch.status, row2, driver: after?.driver?.name }));
      } else check("truck list conflict test: a spare driver exists", false, `veh ${!!veh} spare ${!!spare}`);
    }

    // ── "SAM TPT" and "SAM TRANSPORT" are one transporter ──
    const sam = (await call("GET", "/vendors?limit=100")).data.items.filter((v: any) => /^sam\b/i.test(v.name));
    check("vendor name variants are one transporter (SAM TPT = SAM TRANSPORT)", sam.length === 1, JSON.stringify(sam.map((v: any) => v.name)));

    // ── lane costs are counted once: a loading advance replaces the sheet's loading charge ──
    {
      const entries = (await call("GET", "/finance/entries?limit=200&kind=expense")).data.items as any[];
      const sheetLine = entries.find((e) => e.description === "Loading charges" && e.trip && !e.reversedById && Number(e.total) <= 3000);
      if (sheetLine) {
        const adv = await call("POST", "/advances", {
          payeeName: "Loading hamali",
          vehicleId: sheetLine.vehicle.id,
          tripId: sheetLine.trip.id,
          type: "loading",
          amount: Number(sheetLine.total),
          payment: { paymentReference: "UTR-HAMALI-0001", paymentMode: "cash" },
        });
        const tripEntries = (await call("GET", `/finance/entries?limit=200&tripId=${sheetLine.trip.id}`)).data.items as any[];
        const loadingNet = tripEntries.filter((e) => e.description === "Loading charges" || e.description?.startsWith("Reversal: Paid as advance") || e.source === "advance" && /Loading/.test(e.description ?? "")).reduce((t, e) => t + Number(e.total), 0);
        check(
          "a loading advance on a trip with the sheet's loading charge: the sheet line is reversed, the cost counts once",
          adv.status === 201 && tripEntries.some((e) => e.id === sheetLine.id && e.reversedById) && Math.abs(loadingNet - Number(sheetLine.total)) < 0.01,
          JSON.stringify({ status: adv.status, net: loadingNet, line: sheetLine.total }),
        );
      } else check("lane-cost test: an imported loading charge exists", false);
    }

    // ── the lane's usual trip advance ──
    {
      const rate = await call("POST", "/rates", { origin: "SMOKE ORIGIN", destination: "SMOKE DEST", effectiveFrom: "2026-10-01", freight: 20000, loading: 1100, unloading: 1500, tripAdvance: 1200 });
      const look = await call("GET", "/rates/lookup?origin=SMOKE%20ORIGIN&destination=SMOKE%20DEST&on=2026-10-09");
      check("rate card holds the lane's usual trip advance", rate.status === 201 && look.data?.tripAdvance === "1200.00" && look.data?.unloading === "1500.00", JSON.stringify(look.data));
      const lc = (await call("GET", "/trips/lane-costs?origin=SMOKE%20ORIGIN&destination=SMOKE%20DEST")).data;
      const adv = lc?.charges?.find((x: any) => x.key === "tripAdvance");
      check("the advance form's lane charges take the rate card's trip advance first", adv?.amount === "1200.00" && adv?.source === "rate_card", JSON.stringify(lc?.charges));
    }
  }

  // ── vehicle documents: upload, status in the vehicle list, download ──
  {
    const raw = async (method: string, path: string, body: Buffer | undefined, headers: Record<string, string> = {}) => {
      const u = new URL(`http://localhost${path}`);
      const res = await dispatch(new Request(u, { method, headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "10.0.0.1", ...headers }, body: body ? new Uint8Array(body) : undefined }), u.pathname.replace(/^\/api\/v1\//, "").split("/"));
      return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()) };
    };
    const list0 = (await call("GET", "/vehicles?limit=200")).data.items as any[];
    const target = list0.find((v) => v.documentAlerts.missing > 0 && v.documentAlerts.expired === 0)!;
    check("vehicle list: missing required documents are counted", target?.documentAlerts.missing === 4, JSON.stringify(target?.documentAlerts));
    const badType = await call("POST", "/files/uploads", { ownerType: "vehicle", ownerId: target.id, fileName: "rc.html", contentType: "text/html", sizeBytes: 100 });
    check("document upload refuses a non-PDF / non-image file", badType.status === 422, `status ${badType.status}`);
    const pdf = Buffer.from(["%PDF-1.4", "1 0 obj<<>>endobj", "trailer<<>>", "%%EOF", ""].join(String.fromCharCode(10)));
    const up = await call("POST", "/files/uploads", { ownerType: "vehicle", ownerId: target.id, fileName: "RC.pdf", contentType: "application/pdf", sizeBytes: pdf.length });
    const put = await raw("PUT", new URL(up.data.uploadUrl, "http://localhost").pathname, pdf, up.data.headers);
    const done = await call("POST", `/files/${up.data.fileId}/complete`);
    check("document file uploaded and verified", up.status === 201 && put.status < 300 && done.status === 200, `${up.status} ${put.status} ${done.status} ${JSON.stringify(done.data).slice(0, 120)}`);
    const soon = new Date(Date.now() + 5.5 * 3_600_000 + 10 * 86_400_000).toISOString().slice(0, 10);
    const doc = await call("POST", "/documents", { ownerType: "vehicle", ownerId: target.id, docType: "rc", number: "RC-SMOKE-1", expiresOn: soon, fileId: up.data.fileId });
    check("RC attached to the vehicle with its expiry", doc.status === 201, `status ${doc.status} ${JSON.stringify(doc.data).slice(0, 160)}`);
    const after = ((await call("GET", "/vehicles?limit=200")).data.items as any[]).find((v) => v.id === target.id);
    check("vehicle list: RC now on file (3 missing) and expiring soon", after?.documentAlerts.missing === 3 && after.documentAlerts.expiringSoon === 1, JSON.stringify(after?.documentAlerts));
    const attention = (await call("GET", "/vehicles?limit=200&docs=expiring")).data.items as any[];
    check("vehicle list: documents filter finds it", attention.some((v) => v.id === target.id), `${attention.length} vehicles`);
    const link = await call("GET", `/files/${up.data.fileId}/download-url`);
    const got = link.status === 200 ? await raw("GET", new URL(link.data.url ?? link.data.downloadUrl, "http://localhost").pathname, undefined) : { status: link.status, buffer: Buffer.alloc(0) };
    check("document downloads with the same bytes", got.status === 200 && got.buffer.equals(pdf), `${link.status} ${got.status} ${got.buffer.length} bytes`);
  }

  // ── replacement driver for one trip ──
  {
    const board2 = (await call("GET", "/board")).data.rows as any[];
    const freeTruck = board2.find((r) => r.status === "available" && r.driver);
    const drivers = (await call("GET", `/drivers?limit=200&status=active&vendorId=${freeTruck?.vendorId}`)).data.items as any[];
    const busyIds = new Set(board2.filter((r) => r.trip && ["in_transit", "waiting_unloading"].includes(r.status)).map((r) => r.driver?.id));
    const spare = drivers.find((d) => d.id !== freeTruck?.driver?.id && !d.vehicle && !busyIds.has(d.id)) ?? drivers.find((d) => d.id !== freeTruck?.driver?.id && !busyIds.has(d.id) && !board2.some((r) => r.trip && r.driver?.id === d.id));
    const busyDriver = board2.find((r) => r.status === "in_transit" && r.driver && r.vendorId === freeTruck?.vendorId)?.driver;
    if (freeTruck && busyDriver) {
      const clash = await call("POST", "/board/load", { vehicleId: freeTruck.vehicleId, origin: "MRF TCR", destination: "SALEM FDC", driverId: busyDriver.id });
      check("replacement driver already on a trip is refused", clash.status === 409, `status ${clash.status} ${JSON.stringify(clash.data).slice(0, 120)}`);
    }
    if (freeTruck && spare) {
      const repl = await call("POST", "/board/load", { vehicleId: freeTruck.vehicleId, origin: "MRF TCR", destination: "SALEM FDC", lrNumber: "SMOKE-REPL", driverId: spare.id });
      const veh = await call("GET", `/vehicles/${freeTruck.vehicleId}`);
      check("replacement driver drives this trip; the default driver stays", repl.status === 201 && repl.data.driver?.id === spare.id && veh.data.driver?.id === freeTruck.driver.id, `status ${repl.status} trip ${repl.data.driver?.name} default ${veh.data.driver?.name}`);
    } else check("replacement driver drives this trip; the default driver stays", false, "no free truck or spare driver in the data");
  }

  // ── Lane charges from the booking sheet (trip advance, loading, unloading, commission, freight) ──
  {
    const charge = (c: any, key: string) => c.charges.find((x: any) => x.key === key);
    const tvt = (await call("GET", "/trips/lane-costs?origin=TVT&destination=SALEM%20FDC")).data;
    check(
      "lane charges: TVT → SALEM FDC as in the sheet",
      charge(tvt, "tripAdvance")?.amount === "1500.00" && charge(tvt, "loading")?.amount === "1440.00" && charge(tvt, "unloading")?.amount === "2000.00" && charge(tvt, "commission")?.amount === "200.00" && charge(tvt, "freight")?.amount === "38997.00",
      JSON.stringify(tvt.charges),
    );
    const akm = (await call("GET", "/trips/lane-costs?origin=AKM&destination=SALEM%20FDC")).data;
    check("lane charges: a plant code finds its full-name trips (AKM = ARAKKONAM)", charge(akm, "freight")?.amount === "35365.00" && charge(akm, "unloading")?.amount === "2000.00", JSON.stringify(akm.charges));
    const fresh = (await call("GET", "/trips/lane-costs?origin=NOWHERE%20A&destination=NOWHERE%20B")).data;
    check("lane charges: a new lane offers the usual trip advance only", fresh.trips === 0 && charge(fresh, "tripAdvance")?.source === "all_trips" && fresh.charges.length === 1, JSON.stringify(fresh));
  }

  // ── Create trip form: places from the sheets, optional fields, rules ──
  {
    const places = (await call("GET", "/trips/places")).data as any[];
    const byName = (n: string) => places.find((p) => p.name === n);
    check("trip places: names as the sheets write them", !!byName("TVT") && !!byName("SALEM FDC") && !!byName("PERAMBALUR TCR"), `${places.length} places`);
    check("trip places: plant code tied by the bookings (ARAKKONAM = AKM)", byName("ARAKKONAM")?.code === "AKM" && byName("AKM")?.aliases.includes("ARAKKONAM"), JSON.stringify(byName("ARAKKONAM")));
    check("trip places: a supplier pickup keeps no plant code", byName("EXEL RUBBER") ? byName("EXEL RUBBER").code === null : true, JSON.stringify(byName("EXEL RUBBER")));

    const rows = (await call("GET", "/board")).data.rows as any[];
    const truck = rows.find((r) => r.status === "available" && r.driver);
    if (truck) {
      const base = { vehicleId: truck.vehicleId, origin: "AKM", destination: "TRICHY FDC", loadingDate: "2026-10-08" };
      const same = await call("POST", "/board/load", { ...base, destination: "akm" });
      check("create trip: same source and destination refused", same.status === 422 && JSON.stringify(same.data).includes("same place"), `status ${same.status}`);
      const badNumber = await call("POST", "/board/load", { ...base, customFields: [{ label: "Longitude", type: "number", value: "78,12a" }] });
      check("create trip: a field that is not a number is refused", badNumber.status === 422 && JSON.stringify(badNumber.data).includes("customFields.0.value"), `status ${badNumber.status} ${JSON.stringify(badNumber.data).slice(0, 160)}`);
      const reserved = await call("POST", "/board/load", { ...base, customFields: [{ label: "LR No", type: "text", value: "1" }] });
      check("create trip: LR number cannot hide in the extra fields", reserved.status === 422, `status ${reserved.status}`);
      const dup = await call("POST", "/board/load", { ...base, customFields: [{ label: "Shipment ID", value: "A" }, { label: "shipment id", value: "B" }] });
      check("create trip: the same field twice is refused", dup.status === 422, `status ${dup.status}`);

      const extra = [
        { label: "Longitude", type: "number", value: "78.1234" },
        { label: "Shipment ID", type: "text", value: "SH-10021" },
        { label: "Delivery Date", type: "date", value: "2026-10-10" },
      ];
      const made = await call("POST", "/board/load", { ...base, lrNumber: "SMOKE-FORM", customFields: extra });
      check("create trip: saved as Assigned with the vehicle's driver", made.status === 201 && made.data.status === "assigned" && made.data.vehicle?.id === truck.vehicleId && made.data.driver?.id === truck.driver.id, `status ${made.status} ${made.data.status}`);
      const back = await call("GET", `/trips/${made.data.id}`);
      check(
        "create trip: route codes and extra fields survive a reload",
        back.data.origin?.name === "AKM" && back.data.destination?.name === "TRICHY FDC" && JSON.stringify(back.data.customFields) === JSON.stringify(extra),
        JSON.stringify(back.data.customFields),
      );
      const boardAfter = ((await call("GET", "/board")).data.rows as any[]).find((r) => r.vehicleId === truck.vehicleId);
      check("create trip: on the daily board as waiting for loading", boardAfter?.status === "waiting_loading" && boardAfter.trip?.id === made.data.id, `${boardAfter?.status}`);
      const twice = await call("POST", "/board/load", { ...base, destination: "SALEM FDC" });
      check("create trip: a truck with a trip cannot take another", twice.status === 409, `status ${twice.status}`);
      const edited = await call("PATCH", `/trips/${made.data.id}`, { version: back.data.version, customFields: [...extra, { label: "Reference No.", value: "REF-102" }] });
      check("trip edit: extra fields can be added later", edited.status === 200 && edited.data.customFields.length === 4, `status ${edited.status}`);
    } else check("create trip: a free truck with a driver exists", false);
  }

  // ── Finance portal: Finance user, Mark paid, board status, dashboard, reports ──
  {
    const adminToken = token;
    // admin invites a person with a role and gets the one-time set-password link (no email set up)
    const invite = async (email: string, roleKey: string, pwd: string) => {
      token = adminToken;
      const made = await call("POST", "/users", { name: `Smoke ${roleKey}`, email, roleKey, scopeType: "tenant", vendorIds: [] });
      const link = made.status === 201 ? await call("POST", `/users/${made.data.membershipId}/invite-link`) : { status: made.status, data: null as any };
      const raw = link.data?.url ? new URL(link.data.url).searchParams.get("token") : null;
      const set = raw ? await call("POST", "/auth/password/reset", { token: raw, newPassword: pwd }) : { status: 0, data: null };
      return { made, link, raw, set };
    };
    const fin = await invite("finance.smoke@smslogistics.in", "finance_manager", "FinanceSmoke#2026");
    check("finance: admin creates a Finance Manager (invited)", fin.made.status === 201 && fin.made.data.status === "invited", `status ${fin.made.status} ${JSON.stringify(fin.made.data).slice(0, 120)}`);
    check("finance: admin gets a one-time set-password link", (fin.link.status === 200 || fin.link.status === 201) && !!fin.raw, `status ${fin.link.status}`);
    check("finance: the person sets a password with it", fin.set.status >= 200 && fin.set.status < 300, `status ${fin.set.status}`);
    const reuse = fin.raw ? await call("POST", "/auth/password/reset", { token: fin.raw, newPassword: "Another#Pass2026" }) : { status: 0 };
    check("finance: the link works only once", reuse.status >= 400, `status ${reuse.status}`);

    // a pending advance for a free truck's driver (operations requests it)
    token = adminToken;
    const rows0 = (await call("GET", "/board")).data.rows as any[];
    const truck = rows0.find((r) => r.status === "available" && r.driver && Number(r.advancesPending) === 0);
    const req = await call("POST", "/advances", { driverId: truck.driver.id, vehicleId: truck.vehicleId, type: "trip", amount: 1500, narration: "Smoke: finance portal" });
    check("finance: an advance is requested (pending)", req.status === 201 && req.data.status === "requested", `status ${req.status}`);
    const before = ((await call("GET", "/board")).data.rows as any[]).find((r) => r.vehicleId === truck.vehicleId);
    check("finance: board shows it as pending under the amount", before.advancesPending === "1500.00" && before.advancesPendingCount === 1, `${before.advancesThisMonth} paid · ${before.advancesPending} pending`);

    // the finance user signs in and sees the dashboard
    token = "";
    const fl = await call("POST", "/auth/login", { email: "finance.smoke@smslogistics.in", password: "FinanceSmoke#2026" });
    check("finance: Finance user signs in", fl.status === 200 && fl.data.me?.membership?.roleKey === "finance_manager", `status ${fl.status}`);
    token = fl.data.accessToken;
    const ov1 = await call("GET", "/finance/overview");
    const l = ov1.data.ledger;
    check(
      "finance: dashboard loads; fuel + toll + advances + other = all expenses",
      ov1.status === 200 && Math.abs(Number(l.fuel) + Number(l.toll) + Number(l.advances) + Number(l.other) - Number(l.expenses)) < 0.01 && Math.abs(Number(l.income) - Number(l.expenses) - Number(l.net)) < 0.01,
      JSON.stringify({ ...l, byCategory: undefined }),
    );
    check("finance: pending payments include the request", ov1.data.advances.pending.count >= 1 && Number(ov1.data.advances.pending.amount) >= 1500, JSON.stringify(ov1.data.advances));
    for (const [method, path, body] of [
      ["POST", "/users", { name: "X", email: "x@y.in", roleKey: "viewer", scopeType: "tenant", vendorIds: [] }],
      ["PUT", "/advances/settings", { limits: {} }],
      ["POST", "/advances", { driverId: truck.driver.id, type: "trip", amount: 100 }],
      ["GET", "/reports/gps_history?vehicleId=" + truck.vehicleId, undefined],
    ] as const) {
      const r = await call(method, path, body);
      check(`finance: Finance role refused ${method} ${path.split("?")[0]}`, r.status === 403, `status ${r.status}`);
    }

    // someone without pay rights cannot pay
    const ops = await invite("ops.smoke@smslogistics.in", "operations_manager", "OpsSmoke#2026x");
    token = "";
    const ol = await call("POST", "/auth/login", { email: "ops.smoke@smslogistics.in", password: "OpsSmoke#2026x" });
    token = ol.data?.accessToken ?? "";
    const opsPay = await call("POST", `/advances/${req.data.id}/pay`, { paymentReference: "UTROPS0001", paymentMode: "upi", paidOn: req.data.requestDate, version: req.data.version });
    check("finance: a role without pay rights cannot mark paid", ol.status === 200 && opsPay.status === 403, `login ${ol.status} pay ${opsPay.status} (invite ${ops.made.status})`);

    // Mark paid (finance), once
    token = fl.data.accessToken;
    const paid = await call("POST", `/advances/${req.data.id}/pay`, { paymentReference: "UTRSMOKE0001", paymentMode: "bank_transfer", paidOn: req.data.requestDate, version: req.data.version });
    check("finance: Mark paid saves status, UTR, mode, date and payer", paid.status === 200 && paid.data.status === "paid" && paid.data.paymentReference === "UTRSMOKE0001", `status ${paid.status} ${JSON.stringify(paid.data).slice(0, 160)}`);
    const twice = await call("POST", `/advances/${req.data.id}/pay`, { paymentReference: "UTRSMOKE0002", paymentMode: "bank_transfer", paidOn: req.data.requestDate, version: paid.data.version });
    check("finance: a second payment is refused", twice.status === 409 || twice.status === 422, `status ${twice.status}`);
    const ov2 = await call("GET", "/finance/overview");
    check(
      "finance: dashboard after payment (pending −1500, advances paid +1500)",
      Math.abs(Number(ov1.data.advances.pending.amount) - Number(ov2.data.advances.pending.amount) - 1500) < 0.01 && Math.abs(Number(ov2.data.ledger.advances) - Number(l.advances) - 1500) < 0.01,
      `pending ${ov1.data.advances.pending.amount} → ${ov2.data.advances.pending.amount}; advances ${l.advances} → ${ov2.data.ledger.advances}`,
    );
    // the dashboard charts add up to its cards
    const pts = ov2.data.series.points as { income: string; expenses: string; advancesPaid: string; advancesPaidCount: number }[];
    const sum = (k: "income" | "expenses" | "advancesPaid") => pts.reduce((s, p) => s + Number(p[k]), 0);
    check(
      "finance: chart series add up to the totals (income, expenses, advances paid)",
      ov2.data.series.unit === "day" &&
        Math.abs(sum("income") - Number(ov2.data.ledger.income)) < 0.01 &&
        Math.abs(sum("expenses") - Number(ov2.data.ledger.expenses)) < 0.01 &&
        Math.abs(sum("advancesPaid") - Number(ov2.data.advances.paid.amount)) < 0.01 &&
        pts.reduce((s, p) => s + p.advancesPaidCount, 0) === ov2.data.advances.paid.count,
      `${pts.length} days; income ${sum("income")} / ${ov2.data.ledger.income}; expenses ${sum("expenses")} / ${ov2.data.ledger.expenses}; paid ${sum("advancesPaid")} / ${ov2.data.advances.paid.amount}`,
    );
    const quarter = await call("GET", "/finance/overview?from=2026-07-01&to=2026-10-09");
    check("finance: a long period is charted by month", quarter.status === 200 && quarter.data.series.unit === "month" && quarter.data.series.points.map((p: any) => p.at).join() === "2026-07,2026-08,2026-09,2026-10", JSON.stringify(quarter.data?.series?.points?.map((p: any) => p.at)));

    // the board (vehicle list) shows Paid after a fresh read
    token = adminToken;
    const after = ((await call("GET", "/board")).data.rows as any[]).find((r) => r.vehicleId === truck.vehicleId);
    check(
      "finance: board shows it paid, nothing pending",
      after.advancesPending === "0.00" && Math.abs(Number(after.advancesThisMonth) - Number(before.advancesThisMonth) - 1500) < 0.01,
      `${after.advancesThisMonth} paid · ${after.advancesPending} pending`,
    );
    const again = await call("GET", `/advances/${req.data.id}`);
    check("finance: the status is saved (re-read)", again.data.status === "paid" && again.data.paymentReference === "UTRSMOKE0001", `status ${again.data.status} ${again.data.paymentReference}`);

    // reports and downloads (finance user)
    token = fl.data.accessToken;
    const day = req.data.requestDate as string;
    const pendingRep = await call("GET", `/reports/advances?from=${day}&to=${day}&status=pending`);
    const paidRep = await call("GET", `/reports/advances?from=${day}&to=${day}&status=paid`);
    const row = (paidRep.data.rows as any[]).find((r) => r.code === req.data.code);
    check(
      "finance: advances report: paid with its UTR, not in pending",
      !!row && row.status === "Paid" && row.reference === "UTRSMOKE0001" && !(pendingRep.data.rows as any[]).some((r) => r.code === req.data.code),
      JSON.stringify(row),
    );
    for (const k of ["advance_status", "driver_payments", "monthly_finance"]) {
      const r = await call("GET", `/reports/${k}?from=2026-10-01&to=${day}`);
      check(`finance: report ${k} runs`, r.status === 200 && r.data.rows.length > 0, `status ${r.status} rows ${r.data?.rows?.length}`);
    }
    const exp = async (format: string) => {
      const url = new URL(`http://localhost/api/v1/reports/advances/export?from=${day}&to=${day}&status=paid&format=${format}`);
      const res = await dispatch(new Request(url, { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "10.0.0.1" } }), ["reports", "advances", "export"]);
      return { status: res.status, type: res.headers.get("content-type") ?? "", buffer: Buffer.from(await res.arrayBuffer()) };
    };
    const csv = await exp("csv");
    const csvText = csv.buffer.toString("utf8");
    check("finance: CSV export has title, period and the paid row", csv.status === 200 && csvText.includes("Advances and settlements") && csvText.includes("Period:") && csvText.includes(req.data.code) && csvText.includes("Paid"), csvText.slice(0, 160).replace(/\s+/g, " "));
    const xlsx = await exp("xlsx");
    let xlsxOk = false;
    if (xlsx.status === 200 && xlsx.type.includes("spreadsheetml")) {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsx.buffer as unknown as ArrayBuffer);
      const cells: string[] = [];
      wb.worksheets[0]!.eachRow((r) => r.eachCell((c) => cells.push(String(c.text ?? c.value))));
      xlsxOk = cells.some((c) => c.includes("Advances and settlements")) && cells.includes(req.data.code) && cells.includes("Paid") && cells.includes("UTRSMOKE0001");
    }
    check("finance: Excel export has the paid row", xlsxOk, `status ${xlsx.status} ${xlsx.type}`);
    token = adminToken;
  }

  // ── Trip History PDF (five trips a page; the same scope as the list) ──
  {
    const pdf = async (q: string) => {
      const url = new URL(`http://localhost/api/v1/trips/history/pdf?${q}`);
      const res = await dispatch(new Request(url, { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "10.0.0.1" } }), ["trips", "history", "pdf"]);
      return { status: res.status, type: res.headers.get("content-type") ?? "", disp: res.headers.get("content-disposition") ?? "", buffer: Buffer.from(await res.arrayBuffer()) };
    };
    const hist = (await call("GET", "/trips?view=all&limit=7")).data.items as any[];
    const picked = await pdf(`view=all&ids=${hist.map((t) => t.id).join(",")}`);
    const { PDFDocument } = await import("pdf-lib");
    const pages = picked.status === 200 ? (await PDFDocument.load(picked.buffer)).getPageCount() : 0;
    check(
      "trips: history PDF of picked trips is a real PDF, five trips a page",
      picked.status === 200 && picked.type === "application/pdf" && picked.buffer.toString("latin1").startsWith("%PDF-") && pages === Math.ceil(hist.length / 5) && /VMS_MRF_Trip_History_\d{4}-\d{2}-\d{2}\.pdf/.test(picked.disp),
      `status ${picked.status} ${picked.type} ${pages} pages, ${hist.length} trips`,
    );
    const filtered = await pdf("view=all&limit=5");
    check("trips: history PDF from the list filters", filtered.status === 200 && filtered.buffer.toString("latin1").startsWith("%PDF-"), `status ${filtered.status}`);
    const none = await pdf("ids=00000000-0000-4000-8000-000000000000");
    check("trips: history PDF with no visible trips is refused", none.status === 422, `status ${none.status}`);
  }

  // ── scheduled jobs from a cron service (Vercel Cron: GET + Bearer) ──
  {
    const secret = process.env.CRON_SECRET ?? "";
    const cronCall = async (auth: string) => {
      const u = new URL("http://localhost/api/v1/internal/cron/housekeeping");
      const res = await dispatch(new Request(u, { headers: { authorization: auth, "x-forwarded-for": "10.0.0.2" } }), ["internal", "cron", "housekeeping"]);
      return res.status;
    };
    const ok = secret ? await cronCall(`Bearer ${secret}`) : -1;
    const bad = await cronCall("Bearer wrong-secret-0000000000");
    check("cron: Vercel-style GET with the secret runs a job; a wrong secret is refused", ok === 200 && bad === 403, `ok ${ok} bad ${bad}${secret ? "" : " (no CRON_SECRET in .env.local)"}`);
  }

  // ── default drivers from the sheets ──
  {
    const all = (await call("GET", "/vehicles?limit=200")).data.items as any[];
    const bt = all.find((v) => v.registrationNumber === "TN36BT2355");
    check("a truck outside the truck list takes the driver from its placed indent", bt?.driver?.name === "RAMAN", JSON.stringify(bt?.driver));
    const raman = all.find((v) => v.registrationNumber === "TN36CZ2165");
    check("…without moving a different driver of the same name (Raman Egg stays on CZ 2165)", raman?.driver?.name === "Raman", JSON.stringify(raman?.driver));
    const board = (await call("GET", "/board")).data.rows as any[];
    check("board: the truck with a placed indent and a driver is not 'no driver'", board.find((r) => r.registrationNumber === "TN36BT2355")?.status !== "no_driver");
  }

  // ── daily reports: fuel by bunk, toll ──
  {
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const catalog = (await call("GET", "/reports")).data as any[];
    check("reports list: the two daily reports first, the rarely used ones hidden", catalog[0]?.key === "fuel_by_bunk" && catalog[1]?.key === "toll" && !catalog.some((r) => r.key === "gps_history" || r.key === "invoices") && catalog.length <= 12, catalog.map((r) => r.key).join(","));
    const fb = await call("GET", `/reports/fuel_by_bunk?from=${today}&to=${today}`);
    const groups = (fb.data.rows ?? []).filter((r: any) => r._kind === "group");
    const iocl = groups.find((g: any) => g.filledAt === "IOCL Krishnagiri");
    const fills = (fb.data.rows ?? []).filter((r: any) => r._kind !== "group");
    check("fuel by bunk: one heading per bunk with its subtotal, totals match the fills", fb.status === 200 && !!iocl && Number(iocl.litres) >= 180 && Math.abs(Number(fb.data.totals.litres) - fills.reduce((t: number, r: any) => t + Number(r.litres), 0)) < 0.01, `${groups.length} bunks · ${fills.length} fills`);
    const oneBunk = await call("GET", `/reports/fuel_by_bunk?from=${today}&to=${today}&station=${encodeURIComponent("IOCL Krishnagiri")}`);
    check("fuel by bunk: filter to one bunk", oneBunk.data.rows.filter((r: any) => r._kind === "group").length === 1);
    const stations = await call("GET", "/fuel/stations");
    check("bunk list for the filter", stations.status === 200 && stations.data.includes("IOCL Krishnagiri"), JSON.stringify(stations.data));
    const toll = await call("GET", "/reports/toll?from=2026-10-01&to=2026-10-31");
    const est = (toll.data.rows ?? []).filter((r: any) => r.basis === "Estimated");
    const akm = est.find((r: any) => /^AKM|ARAKKONAM/.test(r.route) && /SALEM/.test(r.route));
    check("toll report: estimates per trip from the lane distance", toll.status === 200 && est.length > 10 && est.every((r: any) => r.km > 0 && Number(r.toll) > 0), `${toll.data.rows?.length} trips · ${est.length} estimated`);
    check("toll estimate is plausible for Arakkonam → Salem (≈280 km, 4 plazas, ≈₹1,700)", !akm || (akm.km >= 240 && akm.km <= 330 && akm.plazas >= 3 && akm.plazas <= 5 && Number(akm.toll) >= 1300 && Number(akm.toll) <= 2200), JSON.stringify(akm));
    const toll3 = await call("GET", "/reports/toll?from=2026-10-01&to=2026-10-31&category=three_axle");
    check("toll: a 3-axle truck pays less than a multi-axle one", Number(toll3.data.totals.toll) < Number(toll.data.totals.toll), `${toll3.data.totals.toll} < ${toll.data.totals.toll}`);
  }

  // ── fleet intelligence dashboard ──
  {
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const range = `from=${today.slice(0, 8)}01&to=${today}`;
    const client0 = await mongoClient();
    const fdb = client0.db(process.env.MONGODB_DB);
    const sumOf = async (kind: string, extra: Record<string, unknown> = {}) =>
      Number(
        (
          await fdb
            .collection("finance_entries")
            .aggregate([{ $match: { status: "posted", deletedAt: null, kind, entryDate: { $gte: `${today.slice(0, 8)}01`, $lte: today }, ...extra } }, { $group: { _id: null, t: { $sum: { $toDecimal: "$amount" } } } }])
            .toArray()
        )[0]?.t ?? 0,
      );
    const dm = await call("GET", `/dashboard/money?${range}`);
    const [rev, exp] = [await sumOf("income"), await sumOf("expense")];
    check("dashboard: revenue and expenses equal the posted finance entries", dm.status === 200 && Math.abs(dm.data.totals.revenue - rev) < 0.01 && Math.abs(dm.data.totals.expenses - exp) < 0.01, `₹${dm.data.totals?.revenue} / ₹${rev} · ₹${dm.data.totals?.expenses} / ₹${exp}`);
    check("dashboard: daily series adds up to the totals", Math.abs(dm.data.daily.reduce((t: number, d: any) => t + d.revenue, 0) - dm.data.totals.revenue) < 0.05);
    check("dashboard: no km recorded → cost/km is empty, not invented", dm.data.totals.distanceKm !== null || dm.data.totals.costPerKm === null);

    // A toll entry posted now shows up in expenses, the toll section and the category filter.
    const veh = await call("GET", `/vehicles/${moving.vehicleId}`);
    const cats = await call("GET", "/finance/categories");
    const toll = (cats.data as any[]).find((c) => c.code === "toll");
    const entry = await call("POST", "/finance/entries", { kind: "expense", categoryId: toll.id, vendorId: veh.data.vendor.id, vehicleId: moving.vehicleId, entryDate: today, amount: "845.00", description: "FASTag Krishnagiri", submit: true });
    const posted = entry.status === 201 ? await call("POST", `/finance/entries/${entry.data.id}/post`, { version: entry.data.version }) : entry;
    check("post a toll expense", posted.status === 200 && posted.data.status === "posted", `status ${posted.status} ${JSON.stringify(posted.data).slice(0, 160)}`);
    const dm2 = await call("GET", `/dashboard/money?${range}`);
    check("dashboard: the toll is in expenses and the toll section", Math.abs(dm2.data.totals.expenses - dm.data.totals.expenses - 845) < 0.01 && dm2.data.toll?.total >= 845, `₹${dm.data.totals.expenses} → ₹${dm2.data.totals.expenses} · toll ${dm2.data.toll?.total}`);
    const dmToll = await call("GET", `/dashboard/money?${range}&category=toll`);
    check("dashboard: category filter narrows expenses only", Math.abs(dmToll.data.totals.expenses - (dm2.data.toll?.total ?? -1)) < 0.01 && dmToll.data.totals.revenue === dm2.data.totals.revenue);
    const dmVeh = await call("GET", `/dashboard/money?${range}&vehicleId=${moving.vehicleId}`);
    check("dashboard: vehicle filter → that vehicle only", dmVeh.status === 200 && dmVeh.data.vehicles.length === 1 && dmVeh.data.vehicles[0].id === moving.vehicleId, `${dmVeh.data.vehicles?.length} vehicles`);

    const df = await call("GET", `/dashboard/fleet?${range}`);
    check("dashboard: fuel fills from today are counted", df.status === 200 && df.data.fuel.fills >= 2 && df.data.fuel.litres >= 360, `${df.data.fuel?.fills} fills · ${df.data.fuel?.litres} L`);
    check("dashboard: trips by status include the completed smoke load", df.data.trips.buckets.completed >= 1 && df.data.trips.total >= df.data.trips.active.length, JSON.stringify(df.data.trips?.buckets));
    check("dashboard: utilization is a share of the fleet", df.data.utilization.daily.every((d: any) => d.pct >= 0 && d.pct <= 100) && df.data.vehicles > 0, `avg ${df.data.utilization?.avgPct}%`);
    check("dashboard: activity lists the newest first", df.data.activity.length > 0 && df.data.activity.every((a: any, i: number, all: any[]) => i === 0 || all[i - 1].at >= a.at));
    const bad = await call("GET", `/dashboard/money?from=${today}&to=${today.slice(0, 8)}01`);
    check("dashboard: an end before the start is refused", bad.status === 422 || today.endsWith("-01"), `status ${bad.status}`);
  }

  // ── clean up ──
  const client = await mongoClient();
  const db = client.db(process.env.MONGODB_DB);
  for (const c of await db.listCollections({}, { nameOnly: true }).toArray()) await db.collection(c.name).drop().catch(() => undefined);
  await client.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
