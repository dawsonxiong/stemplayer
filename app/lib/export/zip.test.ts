import { describe, expect, it } from "vitest";
import { crc32, zipParts } from "./zip";

async function bytes(parts: BlobPart[]): Promise<Uint8Array> {
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("stores each file where its central entry says", async () => {
    const files = ["a.wav", "vocals ünïcode.wav"].map((name, i) => ({
      name,
      data: new TextEncoder().encode(`file ${i} `.repeat(i + 3)),
    }));
    const zip = await bytes(zipParts(files));
    const view = new DataView(zip.buffer);
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    let at = view.getUint32(end + 16, true);
    for (const file of files) {
      expect(view.getUint32(at, true)).toBe(0x02014b50);
      expect(view.getUint16(at + 10, true)).toBe(0); // stored
      expect(view.getUint32(at + 16, true)).toBe(crc32(file.data));
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
      expect(name).toBe(file.name);
      const local = view.getUint32(at + 42, true);
      expect(view.getUint32(local, true)).toBe(0x04034b50);
      expect(view.getUint32(local + 14, true)).toBe(crc32(file.data));
      const dataAt = local + 30 + view.getUint16(local + 26, true);
      expect(zip.subarray(dataAt, dataAt + size)).toEqual(file.data);
      at += 46 + nameLength;
    }
  });
});
