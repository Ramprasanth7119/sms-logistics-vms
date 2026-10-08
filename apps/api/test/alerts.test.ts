import { Test } from "@nestjs/testing";
import { alerts, documents, notificationDeliveries, vehicleStates } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, eq } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MailService } from "../src/infra/messaging/mail.service";
import { AlertScanner } from "../src/worker/alert-scanner";
import { NotificationDispatcher } from "../src/worker/notification-dispatcher";
import { WorkerModule } from "../src/worker/worker.module";
import { drainTelemetry, fleetApi } from "./fleet-helpers";
import { API, bearer, createTestApp, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

const APP_SECRET = "test-whatsapp-app-secret";

/** Stands in for the Telegram Bot API and the WhatsApp Cloud API. */
const calls: { path: string; body: Record<string, unknown> }[] = [];
let mock: Server;

let t: TestApp;
let worker: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>["compile"]>>;
let admin: Session;
let viewer: Session;
let mrfAdmin: Session;
let milkAdmin: Session;
let fleet: ReturnType<typeof fleetApi>;
let gpsToken: string;
let tenantId: string;

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
const patch = (s: Session, path: string, body: object) => t.http().patch(`${API}${path}`).set(bearer(s)).send(body);
const put = (s: Session, path: string, body: object) => t.http().put(`${API}${path}`).set(bearer(s)).send(body);

beforeAll(async () => {
  mock = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      calls.push({ path: req.url ?? "", body });
      res.setHeader("content-type", "application/json");
      if (req.url?.includes("/sendMessage")) {
        if (body.chat_id === "-1005000") return res.writeHead(502).end(JSON.stringify({ ok: false, description: "Bad Gateway" }));
        if (body.chat_id === "-1004000") return res.writeHead(400).end(JSON.stringify({ ok: false, description: "Bad Request: chat not found" }));
        return res.writeHead(200).end(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
      }
      if (req.url?.endsWith("/messages")) return res.writeHead(200).end(JSON.stringify({ messages: [{ id: `wamid.${calls.length}` }] }));
      res.writeHead(404).end("{}");
    });
  });
  await new Promise<void>((r) => mock.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
  t = await createTestApp({ TELEGRAM_API_URL: base, WHATSAPP_API_URL: `${base}/wa`, WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: "verify-me-please" });
  worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  await worker.init();
  [admin, viewer, mrfAdmin, milkAdmin] = (await Promise.all(["admin", "viewer", "mrf.admin", "milk.admin"].map((u) => login(t, seededEmail("b", u))))) as [Session, Session, Session, Session];
  fleet = fleetApi(t, "b");
  tenantId = seeds().b.tenantId;
  gpsToken = (await post(admin, "/gps/accounts", { provider: "generic", name: "Alert tests" })).body.token;
});

afterAll(async () => {
  await worker.close();
  await t.close();
  await new Promise((r) => mock.close(r));
});

let clock = Date.now() - 50 * 60_000;
/** Positions a minute apart (or `stepS`), processed through the telemetry pipeline. */
async function drive(imei: string, points: { speedKph?: number; latitude?: number; longitude?: number; fuelLevelPct?: number; event?: string }[], stepS = 20) {
  const positions = points.map((p) => {
    clock += stepS * 1000;
    return { deviceId: imei, timestamp: new Date(clock).toISOString(), latitude: p.latitude ?? 19.07, longitude: p.longitude ?? 72.88, speedKph: p.speedKph ?? 0, ignition: (p.speedKph ?? 0) > 0, ...(p.fuelLevelPct !== undefined ? { fuelLevelPct: p.fuelLevelPct } : {}), ...(p.event ? { event: p.event } : {}) };
  });
  const res = await t.http().post(`${API}/gps/providers/generic/webhook`).set("x-vms-token", gpsToken).send({ positions });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  await drainTelemetry(t);
}

async function tracked(vendor: "MRF" | "MILK" = "MRF") {
  const crew = await fleet.crewed(admin, vendor);
  const imei = await fleet.gps(admin, crew.vehicle.id);
  return { ...crew, imei };
}

const alertsOf = async (vehicleId: string, type?: string) => (await get(admin, `/alerts?vehicleId=${vehicleId}${type ? `&type=${type}` : ""}`)).body.items as { id: string; type: string; status: string; severity: string; occurrences: number; title: string; resolution: string | null; version: number }[];

describe("rules", () => {
  it("creates the built-in rules and lets only managers change them", async () => {
    const res = await get(admin, "/alerts/rules");
    expect(res.status).toBe(200);
    const types = res.body.filter((r: { parentId: string | null }) => !r.parentId).map((r: { type: string }) => r.type);
    expect(types).toEqual(expect.arrayContaining(["overspeed", "gps_offline", "geofence_entry", "document_expiry", "driver_event", "finance_event"]));
    const overspeed = res.body.find((r: { type: string; parentId: string | null }) => r.type === "overspeed" && !r.parentId);
    expect(overspeed).toMatchObject({ builtIn: true, enabled: true, params: { speedKph: 80, durationS: 30 } });
    expect((await patch(viewer, `/alerts/rules/${overspeed.id}`, { enabled: false, version: overspeed.version })).status).toBe(403);
    expect((await t.http().delete(`${API}/alerts/rules/${overspeed.id}`).set(bearer(admin))).status).toBe(409);
    // A vendor admin cannot change organization-wide rules, only overrides for their vendor.
    expect((await patch(mrfAdmin, `/alerts/rules/${overspeed.id}`, { enabled: false, version: overspeed.version })).status).toBe(404);
    expect((await post(mrfAdmin, "/alerts/rules", { parentId: overspeed.id, vendorId: fleet.vendorId("MILK"), params: { speedKph: 50 } })).status).toBe(403);
  });
});

describe("detection", () => {
  it("raises overspeed only after the duration, with vendor and vehicle overrides, and clears it", async () => {
    const { vehicle, imei } = await tracked();
    const rules = (await get(admin, "/alerts/rules")).body;
    const overspeed = rules.find((r: { type: string; parentId: string | null }) => r.type === "overspeed" && !r.parentId);
    const vendorOverride = await post(mrfAdmin, "/alerts/rules", { parentId: overspeed.id, vendorId: fleet.vendorId("MRF"), params: { speedKph: 60 } });
    expect(vendorOverride.status, JSON.stringify(vendorOverride.body)).toBe(201);
    expect((await post(mrfAdmin, "/alerts/rules", { parentId: overspeed.id, vendorId: fleet.vendorId("MRF"), params: { speedKph: 65 } })).status).toBe(409);
    try {
      const eff = await get(admin, `/alerts/rules/effective?vehicleId=${vehicle.id}`);
      expect(eff.body.find((e: { rule: { type: string } }) => e.rule.type === "overspeed").effective.params).toEqual({ speedKph: 60, durationS: 30 });

      await drive(imei, [{ speedKph: 70 }, { speedKph: 72 }]); // 20 s over: not yet
      expect(await alertsOf(vehicle.id, "overspeed")).toHaveLength(0);
      await drive(imei, [{ speedKph: 75 }, { speedKph: 74 }]); // 60 s over
      let list = await alertsOf(vehicle.id, "overspeed");
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ status: "open", severity: "serious" });
      expect(list[0]!.title).toContain("75 km/h");
      await drive(imei, [{ speedKph: 40 }]);
      list = await alertsOf(vehicle.id, "overspeed");
      expect(list[0]).toMatchObject({ status: "resolved", resolution: "Back under the speed limit" });

      // Switched off for this one vehicle.
      const off = await post(admin, "/alerts/rules", { parentId: overspeed.id, vehicleId: vehicle.id, enabled: false });
      expect(off.status).toBe(201);
      expect(off.body.vendor.id).toBe(fleet.vendorId("MRF"));
      await drive(imei, [{ speedKph: 95 }, { speedKph: 95 }, { speedKph: 95 }, { speedKph: 95 }]);
      expect(await alertsOf(vehicle.id, "overspeed")).toHaveLength(1);
    } finally {
      await t.http().delete(`${API}/alerts/rules/${vendorOverride.body.id}`).set(bearer(admin));
    }
  });

  it("deduplicates repeats into occurrences and keeps vendors apart", async () => {
    const { vehicle, imei } = await tracked();
    await drive(imei, [{ speedKph: 20, event: "sos" }]);
    await drive(imei, [{ speedKph: 0, event: "sos" }]);
    await drive(imei, [{ speedKph: 30, event: "harsh_braking" }]);
    const list = await alertsOf(vehicle.id, "driver_event");
    expect(list).toHaveLength(2);
    const sos = list.find((a) => a.title.startsWith("SOS"))!;
    expect(sos).toMatchObject({ severity: "critical", occurrences: 2, status: "open" });
    expect(list.find((a) => a.title.startsWith("Harsh braking"))).toMatchObject({ severity: "warning" });
    expect((await get(mrfAdmin, `/alerts/${sos.id}`)).status).toBe(200);
    expect((await get(milkAdmin, `/alerts/${sos.id}`)).status).toBe(404);
    expect((await get(viewer, `/alerts/${sos.id}`)).status).toBe(200);
  });

  it("runs custom rules: conditions that hold for a time", async () => {
    const { vehicle, imei } = await tracked();
    const rule = await post(admin, "/alerts/rules", {
      type: "custom",
      name: "Idling with engine on",
      vehicleId: vehicle.id,
      conditions: [
        { metric: "ignition", op: "eq", value: true },
        { metric: "speedKph", op: "lt", value: 3 },
      ],
      forSeconds: 40,
      severity: "info",
    });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    expect((await post(admin, "/alerts/rules", { type: "custom", name: "No conditions" })).status).toBe(422);
    // Crawling at 1 km/h: ignition on and below 3 km/h for 80 s.
    await drive(imei, [{ speedKph: 1 }, { speedKph: 1 }, { speedKph: 1 }, { speedKph: 1 }, { speedKph: 1 }]);
    let list = await alertsOf(vehicle.id, "custom");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ severity: "info", title: expect.stringContaining("Idling with engine on") });
    await drive(imei, [{ speedKph: 30 }]);
    list = await alertsOf(vehicle.id, "custom");
    expect(list[0]).toMatchObject({ status: "resolved", resolution: "Condition cleared" });
  });

  it("flags restricted-zone entry as critical and clears it on exit", async () => {
    const { vehicle, imei } = await tracked();
    const center = { lat: 18.9, lng: 72.8 };
    const ring = [
      [center.lng - 0.01, center.lat - 0.01],
      [center.lng + 0.01, center.lat - 0.01],
      [center.lng + 0.01, center.lat + 0.01],
      [center.lng - 0.01, center.lat + 0.01],
    ];
    const zone = await post(admin, "/geofences", { name: `Restricted ${Date.now()}`, kind: "restricted", shape: "polygon", polygon: ring });
    expect(zone.status, JSON.stringify(zone.body)).toBe(201);
    // Two minutes apart: 1.7 km is plausible driving, not a GPS jump.
    await drive(imei, [{ latitude: center.lat - 0.015, longitude: center.lng, speedKph: 40 }, { latitude: center.lat, longitude: center.lng, speedKph: 40 }], 120);
    let list = await alertsOf(vehicle.id, "geofence_entry");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ severity: "critical", status: "open" });
    await drive(imei, [{ latitude: center.lat - 0.015, longitude: center.lng, speedKph: 40 }], 120);
    list = await alertsOf(vehicle.id, "geofence_entry");
    expect(list[0]!.status).toBe("resolved");
  });

  it("finds vehicles gone offline, documents about to expire, and clears them", async () => {
    const scanner = worker.get(AlertScanner);
    const { vehicle, imei } = await tracked();
    await drive(imei, [{ speedKph: 10 }]);
    await t.owner.update(vehicleStates).set({ receivedAt: new Date(Date.now() - 3 * 3600_000) }).where(eq(vehicleStates.vehicleId, vehicle.id));
    await scanner.runOnce({ tenantId, slow: false });
    expect((await alertsOf(vehicle.id, "gps_offline"))[0]).toMatchObject({ status: "open", severity: "serious" });
    await drive(imei, [{ speedKph: 10 }]);
    await scanner.runOnce({ tenantId, slow: false });
    expect((await alertsOf(vehicle.id, "gps_offline"))[0]).toMatchObject({ status: "resolved", resolution: "Back online" });

    const expires = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const docId = uuidv7();
    await t.owner.insert(documents).values({ id: docId, tenantId, vendorId: fleet.vendorId("MRF"), ownerType: "vehicle", ownerId: vehicle.id, docType: "puc", number: "PUC-ALERT-1", expiresOn: expires });
    await scanner.runOnce({ tenantId, slow: true });
    const doc = (await alertsOf(vehicle.id, "document_expiry"))[0];
    expect(doc).toMatchObject({ status: "open", severity: "warning" });
    expect(doc!.title).toMatch(/expires in [45] days/);
    await scanner.runOnce({ tenantId, slow: true }); // once per document and stage
    expect(await alertsOf(vehicle.id, "document_expiry")).toHaveLength(1);
    await t.owner.update(documents).set({ isCurrent: 0 }).where(eq(documents.id, docId));
    await scanner.runOnce({ tenantId, slow: true });
    expect((await alertsOf(vehicle.id, "document_expiry"))[0]).toMatchObject({ status: "resolved", resolution: "Document renewed" });
  });
});

describe("notifications", () => {
  it("delivers to in-app, email, Telegram and WhatsApp, retries transient failures and tracks receipts", async () => {
    const dispatcher = worker.get(NotificationDispatcher);
    await dispatcher.runOnce(); // flush what earlier tests queued
    const { vehicle, imei } = await tracked();

    // Channel set-up: secrets are stored, never returned.
    expect((await put(admin, "/notifications/channels/telegram", { enabled: true, secret: "not-a-token" })).status).toBe(422);
    const tg = await put(admin, "/notifications/channels/telegram", { enabled: true, secret: "123456789:AAH-test-token-abcdefghijklmnopqrstu" });
    expect(tg.body).toMatchObject({ channel: "telegram", enabled: true, configured: true });
    expect(JSON.stringify(tg.body)).not.toContain("AAH-test-token");
    const wa = await put(admin, "/notifications/channels/whatsapp", { enabled: true, config: { provider: "meta", phoneNumberId: "1098765", templateName: "vms_alert", language: "en" }, secret: "EAAG-whatsapp-access-token" });
    expect(wa.status, JSON.stringify(wa.body)).toBe(200);
    expect((await put(viewer, "/notifications/channels/email", { enabled: true })).status).toBe(403);

    const test = await post(admin, "/notifications/channels/telegram/test", { address: "-1001234567" });
    expect(test.body).toEqual({ ok: true, error: null });
    expect(calls.at(-1)).toMatchObject({ path: "/bot123456789:AAH-test-token-abcdefghijklmnopqrstu/sendMessage", body: { chat_id: "-1001234567" } });

    const vehicleTarget = await post(mrfAdmin, "/notifications/targets", { channel: "telegram", name: "MRF night desk", address: "-1009876543", vehicleId: vehicle.id });
    expect(vehicleTarget.status, JSON.stringify(vehicleTarget.body)).toBe(201);
    expect(vehicleTarget.body.vendor.id).toBe(fleet.vendorId("MRF"));
    expect((await post(mrfAdmin, "/notifications/targets", { channel: "telegram", name: "Everyone", address: "-1009876544" })).status).toBe(403);
    expect((await post(admin, "/notifications/targets", { channel: "whatsapp", name: "Bad", address: "98765" })).status).toBe(422);
    const created = await Promise.all([
      post(admin, "/notifications/targets", { channel: "whatsapp", name: "Ops manager phone", address: "+919876500001", vehicleId: vehicle.id }),
      post(admin, "/notifications/targets", { channel: "telegram", name: "Flaky group", address: "-1005000", vehicleId: vehicle.id }),
      post(admin, "/notifications/targets", { channel: "telegram", name: "Wrong group", address: "-1004000", vehicleId: vehicle.id }),
      post(admin, "/notifications/targets", { channel: "telegram", name: "Critical only", address: "-1007777", vehicleId: vehicle.id, minSeverity: "critical" }),
    ]);
    created.forEach((c) => expect(c.status, JSON.stringify(c.body)).toBe(201));

    // Harsh driving on this vehicle goes to every channel.
    const rules = (await get(admin, "/alerts/rules")).body;
    const driverEvent = rules.find((r: { type: string; parentId: string | null }) => r.type === "driver_event" && !r.parentId);
    const channels = await post(admin, "/alerts/rules", { parentId: driverEvent.id, vehicleId: vehicle.id, channels: ["in_app", "email", "telegram", "whatsapp"] });
    expect(channels.status).toBe(201);
    await drive(imei, [{ speedKph: 30, event: "harsh_acceleration" }]);
    const [alert] = await alertsOf(vehicle.id, "driver_event");
    let detail = (await get(admin, `/alerts/${alert!.id}`)).body;
    const byChannel = (c: string) => detail.deliveries.filter((d: { channel: string }) => d.channel === c);
    expect(byChannel("in_app").length).toBeGreaterThan(0);
    expect(byChannel("email").length).toBeGreaterThan(0);
    expect(byChannel("telegram").map((d: { recipient: string }) => d.recipient).sort()).toEqual(["Flaky group", "MRF night desk", "Wrong group"]);
    expect(byChannel("whatsapp")).toHaveLength(1);
    expect(detail.deliveries.every((d: { status: string }) => d.status === "queued")).toBe(true);

    const mail = worker.get(MailService);
    const before = mail.sent.length;
    const result = await dispatcher.runOnce();
    expect(result.failed).toBeGreaterThanOrEqual(1);
    expect(result.retrying).toBeGreaterThanOrEqual(1);
    detail = (await get(admin, `/alerts/${alert!.id}`)).body;
    const status = (recipient: string) => detail.deliveries.find((d: { recipient: string }) => d.recipient === recipient);
    expect(status("MRF night desk")).toMatchObject({ status: "sent", attempts: 1 });
    expect(status("Flaky group")).toMatchObject({ status: "retrying", attempts: 1, error: expect.stringContaining("502") });
    expect(status("Flaky group").nextAttemptAt).not.toBeNull();
    expect(status("Wrong group")).toMatchObject({ status: "failed", error: expect.stringContaining("chat not found") });
    expect(status("Ops manager phone")).toMatchObject({ status: "sent" });
    expect(byChannel("in_app").length).toBeGreaterThan(0);
    expect(detail.deliveries.filter((d: { channel: string; status: string }) => d.channel === "in_app").every((d: { status: string }) => d.status === "delivered")).toBe(true);
    expect(mail.sent.length).toBeGreaterThan(before);
    expect(mail.sent.at(-1)!.subject).toContain("Harsh acceleration");
    const waCall = calls.find((c) => c.path === "/wa/1098765/messages");
    expect(waCall?.body).toMatchObject({ to: "919876500001", type: "template", template: { name: "vms_alert" } });

    // WhatsApp receipts: signed by the app secret.
    const waId = (await t.owner.select().from(notificationDeliveries).where(and(eq(notificationDeliveries.alertId, alert!.id), eq(notificationDeliveries.channel, "whatsapp"))))[0]!.providerMessageId!;
    const receipt = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: waId, status: "delivered" }] } }] }] });
    const sign = (b: string) => `sha256=${createHmac("sha256", APP_SECRET).update(b).digest("hex")}`;
    expect((await t.http().post(`${API}/notifications/webhooks/whatsapp`).set("content-type", "application/json").set("x-hub-signature-256", "sha256=bad").send(receipt)).status).toBe(401);
    const ok = await t.http().post(`${API}/notifications/webhooks/whatsapp`).set("content-type", "application/json").set("x-hub-signature-256", sign(receipt)).send(receipt);
    expect(ok.body).toEqual({ updated: 1 });
    detail = (await get(admin, `/alerts/${alert!.id}`)).body;
    expect(status("Ops manager phone")).toMatchObject({ status: "delivered", deliveredAt: expect.any(String) });
    const verify = await t.http().get(`${API}/notifications/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me-please&hub.challenge=4242`);
    expect(verify.text).toBe("4242");

    // An SOS goes to the critical-only group too.
    await drive(imei, [{ speedKph: 0, event: "sos" }]);
    const sos = (await alertsOf(vehicle.id, "driver_event")).find((a) => a.title.startsWith("SOS"))!;
    const sosDetail = (await get(admin, `/alerts/${sos.id}`)).body;
    expect(sosDetail.deliveries.map((d: { recipient: string }) => d.recipient)).toContain("Critical only");

    const log = await get(admin, "/notifications/deliveries?status=problem");
    expect(log.body.items.map((d: { recipient: string }) => d.recipient)).toEqual(expect.arrayContaining(["Wrong group", "Flaky group"]));
  });

  it("fills the user's inbox and holds non-critical messages in quiet hours", async () => {
    const dispatcher = worker.get(NotificationDispatcher);
    const { vehicle, imei } = await tracked();
    await drive(imei, [{ speedKph: 10, event: "harsh_cornering" }]);
    await dispatcher.runOnce();
    const inbox = await get(admin, "/notifications/inbox?unread=true");
    expect(inbox.status).toBe(200);
    const mine = inbox.body.items.find((i: { title: string }) => i.title.includes("Harsh cornering"));
    expect(mine).toMatchObject({ read: false, severity: "warning" });
    const read = await post(admin, "/notifications/inbox/read", { ids: [mine.id] });
    expect(read.body.unread).toBe(inbox.body.unread - 1);

    // Acknowledge and resolve.
    const [a] = await alertsOf(vehicle.id, "driver_event");
    expect((await post(viewer, `/alerts/${a!.id}/acknowledge`, { version: a!.version })).status).toBe(403);
    const ack = await post(admin, `/alerts/${a!.id}/acknowledge`, { version: a!.version, note: "Called the driver" });
    expect(ack.body).toMatchObject({ status: "acknowledged", acknowledgedBy: expect.any(String) });
    expect((await post(admin, `/alerts/${a!.id}/acknowledge`, { version: ack.body.version })).status).toBe(409);
    const resolved = await post(admin, `/alerts/${a!.id}/resolve`, { version: ack.body.version, note: "Pothole, no issue" });
    expect(resolved.body).toMatchObject({ status: "resolved", resolution: "Pothole, no issue" });

    // Quiet hours: email waits; critical alerts are sent anyway.
    expect((await put(admin, "/notifications/settings", { quietHours: { start: "00:00", end: "23:59", bypassSeverity: "critical" } })).status).toBe(200);
    try {
      const rules = (await get(admin, "/alerts/rules")).body;
      const driverEvent = rules.find((r: { type: string; parentId: string | null }) => r.type === "driver_event" && !r.parentId);
      await post(admin, "/alerts/rules", { parentId: driverEvent.id, vehicleId: vehicle.id, channels: ["in_app", "email"] });
      await drive(imei, [{ speedKph: 40, event: "harsh_braking" }]);
      const quiet = (await alertsOf(vehicle.id, "driver_event")).find((x) => x.title.startsWith("Harsh braking"))!;
      const rows = await t.owner.select().from(notificationDeliveries).where(eq(notificationDeliveries.alertId, quiet.id));
      expect(rows.filter((r) => r.channel === "email").every((r) => r.nextAttemptAt.getTime() > Date.now() + 60_000)).toBe(true);
      expect(rows.filter((r) => r.channel === "in_app").every((r) => r.nextAttemptAt.getTime() <= Date.now())).toBe(true);
    } finally {
      await put(admin, "/notifications/settings", { quietHours: null });
    }
  });

  it("summarises open alerts", async () => {
    const res = await get(admin, "/alerts/summary");
    expect(res.status).toBe(200);
    expect(res.body.active).toBeGreaterThan(0);
    expect(res.body.bySeverity.critical).toBeGreaterThan(0);
    expect(res.body.daily).toHaveLength(14);
    expect(res.body.deliveries.failed).toBeGreaterThan(0);
    const open = await t.owner.select({ id: alerts.id }).from(alerts).where(and(eq(alerts.tenantId, tenantId), eq(alerts.status, "open")));
    const bulk = await post(admin, "/alerts/bulk", { ids: open.slice(0, 3).map((o) => o.id), action: "acknowledge" });
    expect(bulk.body.updated).toBeGreaterThan(0);
  });
});
