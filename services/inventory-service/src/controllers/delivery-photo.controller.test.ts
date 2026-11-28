import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../lib/prisma", () => ({ prisma: {} }));

import { createApp } from "../app";
import { setImageProcessor } from "../services/photo-storage.service";
import { deliveryPhotoDir } from "../services/delivery-photo-storage.service";

const KEY = "delivery-photo-test-key-with-enough-length";
const orderId = "66666666-6666-4666-8666-666666666666";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PROCESSED = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xdb]), Buffer.from("no-exif")]);

let server: Server;
let baseUrl: string;
let uploadRoot: string;
const form = (data: Buffer, type = "image/jpeg") => {
  const body = new FormData();
  body.append("photo", new Blob([new Uint8Array(data)], { type }), "proof.jpg");
  return body;
};
const put = (body: FormData, key: string | null = KEY, id = orderId) =>
  fetch(`${baseUrl}/api/inventory/internal/delivery-photos/${id}`, { method: "PUT", body, headers: key ? { "x-internal-api-key": key } : {} });

beforeAll(async () => {
  process.env.PURCHASE_SYNC_API_KEY = KEY;
  uploadRoot = await mkdtemp(path.join(os.tmpdir(), "delivery-photos-"));
  process.env.INVENTORY_UPLOAD_DIR = path.join(uploadRoot, "inventory");
  setImageProcessor(async () => PROCESSED);
  server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  setImageProcessor(null);
  delete process.env.PURCHASE_SYNC_API_KEY;
  await rm(uploadRoot, { recursive: true, force: true });
});

describe("proof-of-delivery photo storage (internal, for shopping-list-service)", () => {
  it("needs the internal key: no key 401, never reachable with a user token alone", async () => {
    expect((await put(form(JPEG), null)).status).toBe(401);
    expect((await put(form(JPEG), "wrong-key-wrong-key-wrong-key-wrong-key-x")).status).toBe(401);
  });

  it("validates the image (real type, one file) and the order id", async () => {
    expect((await put(form(Buffer.from("not an image"), "image/jpeg"))).status).toBe(400);
    expect((await put(form(JPEG, "image/gif"))).status).toBe(400);
    expect((await put(form(JPEG), KEY, "not-an-id")).status).toBe(404);
  });

  it("stores the re-encoded JPEG (EXIF dropped by the pipeline); a new photo replaces the old file; serves it with the key", async () => {
    const first = await put(form(JPEG));
    expect(first.status).toBe(201);
    const { data: { fileName } } = await first.json() as { data: { fileName: string } };
    expect(fileName).toMatch(/^[a-f0-9]{32}\.jpg$/);
    const folder = path.join(deliveryPhotoDir(), orderId);
    expect(await readFile(path.join(folder, fileName))).toEqual(PROCESSED);

    const second = await put(form(JPEG));
    const replaced = (await second.json() as { data: { fileName: string } }).data.fileName;
    expect(await readdir(folder)).toEqual([replaced]);
    expect(existsSync(path.join(folder, fileName))).toBe(false);

    const served = await fetch(`${baseUrl}/api/inventory/internal/delivery-photos/${orderId}/${replaced}`, { headers: { "x-internal-api-key": KEY } });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toMatch(/image\/jpeg/);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(PROCESSED);
    expect((await fetch(`${baseUrl}/api/inventory/internal/delivery-photos/${orderId}/${replaced}`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/inventory/internal/delivery-photos/${orderId}/${fileName}`, { headers: { "x-internal-api-key": KEY } })).status).toBe(404);
  });
});
