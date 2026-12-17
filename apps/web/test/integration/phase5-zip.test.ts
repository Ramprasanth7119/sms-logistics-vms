import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { assertSafeZip, UnsafeZipError } from "@/server/infra/zip-guard";
import { buildWorld, signIn, type Client } from "./world";

/** A minimal zip writer: `lieAbout` replaces an entry's declared unpacked size in the directory. */
function zip(entries: { name: string; data: Buffer; lieAbout?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const dir: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const packed = deflateRawSync(e.data);
    const size = e.lieAbout ?? e.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(e.data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(e.data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    dir.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const dirBuf = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}

const zeros = (mb: number) => Buffer.alloc(mb * 1024 * 1024);

describe("S20 Excel zip-bomb guard", () => {
  let admin: Client;
  beforeAll(async () => {
    const world = await buildWorld();
    admin = await signIn(world.users.adminA.email);
  });

  it("accepts the client's real workbooks", () => {
    for (const f of ["Today Booking.xlsx", "Indent Sheet.xlsx", "MRF truck details.xlsx"]) {
      expect(() => assertSafeZip(readFileSync(`../../docs/reference/client-data/${f}`))).not.toThrow();
    }
  });

  it("refuses a bomb, a file that understates its sizes, and too many parts", () => {
    const bomb = zip([{ name: "xl/worksheets/sheet1.xml", data: zeros(200) }]);
    expect(bomb.length).toBeLessThan(3 * 1024 * 1024);
    expect(() => assertSafeZip(bomb)).toThrow(UnsafeZipError);
    // The directory claims 1 KB; the cap on inflating catches the truth.
    const liar = zip([{ name: "xl/sharedStrings.xml", data: zeros(80), lieAbout: 1024 }]);
    expect(() => assertSafeZip(liar)).toThrow(/unpacked size over the limit/);
    const many = zip(Array.from({ length: 501 }, (_, i) => ({ name: `p${i}.xml`, data: Buffer.from("x") })));
    expect(() => assertSafeZip(many)).toThrow(/501 parts/);
    expect(() => assertSafeZip(Buffer.from("PK not really a zip"))).toThrow(UnsafeZipError);
  });

  it("answers 422 to a 3 MB bomb through the import route in under a second", async () => {
    // A bomb that also passes the route's own checks: "PK" first and under 3 MB.
    const bomb = zip([{ name: "[Content_Types].xml", data: Buffer.from("<Types/>") }, { name: "xl/worksheets/sheet1.xml", data: zeros(1000) }]);
    expect(bomb.length).toBeLessThan(3 * 1024 * 1024);
    const started = Date.now();
    const res = await admin.call("POST", "/imports/inspect", { fileName: "bomb.xlsx", contentBase64: bomb.toString("base64") });
    expect(res.status, JSON.stringify(res.data)).toBe(422);
    expect(JSON.stringify(res.data)).toContain("not a normal Excel workbook");
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
