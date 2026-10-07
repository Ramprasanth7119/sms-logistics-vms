import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

async function upload(t: TestApp, s: Session, ownerType: string, ownerId: string, body: Buffer, declaredSize = body.length) {
  const created = await t
    .http()
    .post(`${API}/files/uploads`)
    .set(bearer(s))
    .send({ ownerType, ownerId, fileName: "RC copy (front).png", contentType: "image/png", sizeBytes: declaredSize });
  expect(created.status).toBe(201);
  const put = await fetch(created.body.uploadUrl, { method: "PUT", headers: created.body.headers, body });
  if (!put.ok) throw new Error(`Upload failed: ${put.status} ${await put.text()} url=${created.body.uploadUrl}`);
  return created.body.fileId as string;
}

describe("file uploads", () => {
  let t: TestApp;
  let adminA: Session;
  let adminB: Session;
  beforeAll(async () => {
    t = await createTestApp();
    adminA = await login(t, seededEmail("a", "admin"));
    adminB = await login(t, seededEmail("b", "admin"));
  });
  afterAll(() => t.close());

  it("uploads directly to storage, verifies, and serves a signed download URL", async () => {
    const fileId = await upload(t, adminA, "vendor", seeds().a.vendorIds.MRF!, PNG);
    const done = await t.http().post(`${API}/files/${fileId}/complete`).set(bearer(adminA));
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: "uploaded", fileName: "RC copy (front).png", sizeBytes: PNG.length });

    const link = await t.http().get(`${API}/files/${fileId}/download-url`).set(bearer(adminA));
    expect(link.status).toBe(200);
    expect(link.body.url).toContain("X-Amz-Signature");
    const downloaded = Buffer.from(await (await fetch(link.body.url)).arrayBuffer());
    expect(downloaded.equals(PNG)).toBe(true);
  });

  it("rejects an upload whose size does not match the declaration", async () => {
    const fileId = await upload(t, adminA, "vendor", seeds().a.vendorIds.MRF!, PNG, PNG.length + 10);
    const done = await t.http().post(`${API}/files/${fileId}/complete`).set(bearer(adminA));
    expect(done.status).toBe(415);
    expect((await t.http().get(`${API}/files/${fileId}`).set(bearer(adminA))).body.status).toBe("rejected");
  });

  it("does not expose files across tenants or vendors", async () => {
    const fileId = await upload(t, adminA, "vendor", seeds().a.vendorIds.MILK!, PNG);
    await t.http().post(`${API}/files/${fileId}/complete`).set(bearer(adminA));

    expect((await t.http().get(`${API}/files/${fileId}`).set(bearer(adminB))).status).toBe(404);
    expect((await t.http().get(`${API}/files/${fileId}/download-url`).set(bearer(adminB))).status).toBe(404);

    const mrfAdmin = await login(t, seededEmail("a", "mrf.admin"));
    expect((await t.http().get(`${API}/files/${fileId}`).set(bearer(mrfAdmin))).status).toBe(404);
  });

  it("refuses attaching files to another tenant's records and disallowed types", async () => {
    const foreign = await t
      .http()
      .post(`${API}/files/uploads`)
      .set(bearer(adminB))
      .send({ ownerType: "vendor", ownerId: seeds().a.vendorIds.MRF, fileName: "x.png", contentType: "image/png", sizeBytes: 10 });
    expect(foreign.status).toBe(404);

    const exe = await t
      .http()
      .post(`${API}/files/uploads`)
      .set(bearer(adminA))
      .send({ ownerType: "vendor", ownerId: seeds().a.vendorIds.MRF, fileName: "x.exe", contentType: "application/x-msdownload", sizeBytes: 10 });
    expect(exe.status).toBe(422);

    const huge = await t
      .http()
      .post(`${API}/files/uploads`)
      .set(bearer(adminA))
      .send({ ownerType: "vendor", ownerId: seeds().a.vendorIds.MRF, fileName: "x.pdf", contentType: "application/pdf", sizeBytes: 50 * 1024 * 1024 });
    expect(huge.status).toBe(422);
  });
});
