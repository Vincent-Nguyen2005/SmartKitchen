import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";

const mocks = vi.hoisted(() => ({
  prisma: {
    purchase: { findFirst: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    deliveryPhotoLog: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  },
}));
vi.mock("../lib/prisma", () => ({ prisma: mocks.prisma }));

import { adminDeliveryPhotoView, DeliveryPhotoService, deliveryPhotoRefusal } from "./delivery-photo.service";
import { shipperMaySeePhoto } from "./delivery-photo-view";
import { customerOrderView, mapPins, MAP_NEARBY_KM } from "./orders.service";
import { periodRange, reconcile, shipperCashOf, type DeliveredOrder } from "./revenue.service";
import shoppingListRouter from "../routes/shopping-list.route";
import { clearShipperCache } from "../middleware/auth.middleware";
import { errorHandler } from "../middleware/error.middleware";

const shipper = "44444444-4444-4444-8444-444444444444";
const otherShipper = "44444444-4444-4444-8444-444444444445";
const orderId = "66666666-6666-4666-8666-666666666666";
const FILE = "f".repeat(32) + ".jpg";
const JPEG_BODY = Buffer.from("--b\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"p.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n\xff\xd8\xff\r\n--b--\r\n", "latin1");
const MULTIPART = "multipart/form-data; boundary=b";

const okFetch = (fileName = "a".repeat(32) + ".jpg") => vi.fn(async () => new Response(JSON.stringify({ success: true, data: { fileName } }), { status: 201, headers: { "content-type": "application/json" } }));
const upload = (fetcher: ReturnType<typeof vi.fn>) => DeliveryPhotoService.upload(orderId, shipper, JPEG_BODY, MULTIPART, fetcher as unknown as typeof fetch);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.prisma.purchase.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.deliveryPhotoLog.create.mockResolvedValue({});
  mocks.prisma.deliveryPhotoLog.findMany.mockResolvedValue([]);
});
afterEach(() => { vi.unstubAllGlobals(); clearShipperCache(); vi.useRealTimers(); });

describe("proof-of-delivery photo: who may upload or replace it", () => {
  it("the order's own shipper while SHIPPING and after DELIVERED; never CANCELLED / FAILED / PENDING; another shipper's order is 404", () => {
    expect(deliveryPhotoRefusal({ status: "SHIPPING", shipperId: shipper }, shipper)).toBeNull();
    expect(deliveryPhotoRefusal({ status: "DELIVERED", shipperId: shipper }, shipper)).toBeNull();
    expect(deliveryPhotoRefusal({ status: "FAILED", shipperId: shipper }, shipper)?.statusCode).toBe(409);
    expect(deliveryPhotoRefusal({ status: "CANCELLED", shipperId: shipper }, shipper)?.statusCode).toBe(409);
    expect(deliveryPhotoRefusal({ status: "SHIPPING", shipperId: otherShipper }, shipper)?.statusCode).toBe(404);
    expect(deliveryPhotoRefusal({ status: "DELIVERED", shipperId: otherShipper }, shipper)?.statusCode).toBe(404);
    expect(deliveryPhotoRefusal({ status: "PENDING", shipperId: null }, shipper)?.statusCode).toBe(404);
    expect(deliveryPhotoRefusal(null, shipper)?.statusCode).toBe(404);
  });

  it("own SHIPPING order: forwarded with the internal key, saved on the order, logged (UPLOAD); the shipper gets their photo URL back", async () => {
    mocks.prisma.purchase.findFirst.mockResolvedValueOnce({ id: orderId, status: "SHIPPING", shipperId: shipper, deliveryPhotoFile: null });
    const fetcher = okFetch();
    const result = await upload(fetcher);
    expect(result.hasDeliveryPhoto).toBe(true);
    expect(result.deliveryPhoto.url).toMatch(new RegExp(`^/api/shopping-list/shipper/orders/${orderId}/delivery-photo\\?v=\\d+$`));
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/api/inventory/internal/delivery-photos/${orderId}$`));
    expect((init.headers as Record<string, string>)["x-internal-api-key"]).toBeTruthy();
    expect((init.headers as Record<string, string>)["content-type"]).toBe(MULTIPART);
    expect(mocks.prisma.purchase.updateMany).toHaveBeenCalledWith({ where: { id: orderId, shipperId: shipper, status: { in: ["SHIPPING", "DELIVERED"] } }, data: { deliveryPhotoFile: "a".repeat(32) + ".jpg", deliveryPhotoAt: expect.any(Date) } });
    expect(mocks.prisma.deliveryPhotoLog.create).toHaveBeenLastCalledWith({ data: { shipperId: shipper, orderId, action: "UPLOAD" } });
  });

  it("replacing after DELIVERED has no time limit (months later) and is logged as REPLACE", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-06-01T03:00:00Z"));
    mocks.prisma.purchase.findFirst.mockResolvedValueOnce({ id: orderId, status: "DELIVERED", shipperId: shipper, deliveryPhotoFile: FILE, deliveredAt: new Date("2026-11-29T03:00:00Z") });
    await upload(okFetch("b".repeat(32) + ".jpg"));
    expect(mocks.prisma.deliveryPhotoLog.create).toHaveBeenLastCalledWith({ data: { shipperId: shipper, orderId, action: "REPLACE" } });
    expect(mocks.prisma.purchase.updateMany).toHaveBeenCalledTimes(1);
  });

  it("another shipper's order, a CANCELLED or a FAILED one: refused before anything is stored", async () => {
    const fetcher = okFetch();
    for (const order of [{ status: "SHIPPING", shipperId: otherShipper }, { status: "DELIVERED", shipperId: otherShipper }, { status: "CANCELLED", shipperId: shipper }, { status: "FAILED", shipperId: shipper }]) {
      mocks.prisma.purchase.findFirst.mockResolvedValueOnce({ id: orderId, ...order, deliveryPhotoFile: null });
      await expect(upload(fetcher)).rejects.toMatchObject({ statusCode: order.shipperId === otherShipper ? 404 : 409 });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(mocks.prisma.purchase.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.deliveryPhotoLog.create).not.toHaveBeenCalled();
  });

  it("the storage refuses the image (type / size): same status, nothing saved; the order changed meanwhile: 409", async () => {
    mocks.prisma.purchase.findFirst.mockResolvedValue({ id: orderId, status: "SHIPPING", shipperId: shipper, deliveryPhotoFile: null });
    const tooLarge = vi.fn(async () => new Response(JSON.stringify({ error: "PHOTO_TOO_LARGE", message: "too large" }), { status: 413 }));
    await expect(upload(tooLarge)).rejects.toMatchObject({ statusCode: 413, code: "PHOTO_TOO_LARGE" });
    expect(mocks.prisma.purchase.updateMany).not.toHaveBeenCalled();
    mocks.prisma.purchase.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(upload(okFetch())).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe("proof-of-delivery photo: who may see it", () => {
  it("admin detail: the latest photo and 'Đã thay ảnh N lần' (uploads − 1); nothing without a photo", () => {
    const takenAt = new Date("2026-11-29T03:00:00Z");
    expect(adminDeliveryPhotoView({ id: orderId, deliveryPhotoFile: "f.jpg", deliveryPhotoAt: takenAt }, 3)).toEqual({ url: `/api/shopping-list/admin/orders/${orderId}/delivery-photo?v=${takenAt.getTime()}`, takenAt: takenAt.toISOString(), replacements: 2 });
    expect(adminDeliveryPhotoView({ id: orderId, deliveryPhotoFile: "f.jpg", deliveryPhotoAt: takenAt }, 1)?.replacements).toBe(0);
    expect(adminDeliveryPhotoView({ id: orderId, deliveryPhotoFile: null, deliveryPhotoAt: null }, 0)).toBeNull();
  });

  it("the owning shipper sees only a photo they took on their own order", () => {
    const order = { status: "DELIVERED", shipperId: shipper, deliveryPhotoFile: FILE };
    expect(shipperMaySeePhoto(order, shipper, shipper)).toBe(true);
    expect(shipperMaySeePhoto(order, otherShipper, shipper)).toBe(false); // taken by the shipper before an unassign
    expect(shipperMaySeePhoto({ ...order, shipperId: otherShipper }, otherShipper, shipper)).toBe(false);
    expect(shipperMaySeePhoto({ ...order, deliveryPhotoFile: null }, shipper, shipper)).toBe(false);
    expect(shipperMaySeePhoto({ ...order, status: "FAILED" }, shipper, shipper)).toBe(false);
  });

  it("customer order views never include it", () => {
    const view = customerOrderView({ id: orderId, status: "DELIVERED", total: 1000, deliveryPhotoFile: "f.jpg", deliveryPhotoAt: new Date() });
    expect(view).toEqual({ id: orderId, status: "DELIVERED", total: 1000 });
    expect(JSON.stringify(view)).not.toMatch(/deliveryPhoto/);
  });

  it("photo routes: admin route ADMIN only; shipper route only for the shipper who took it on their own order (404 otherwise); customers never", async () => {
    const as = (role: string, userId: string) => (req: Request, _res: Response, next: NextFunction) => { (req as Request & { authUser: unknown }).authUser = { userId, token: "t", role }; next(); };
    const server = await new Promise<import("node:http").Server>((resolve) => {
      const made = express()
        .use("/as-admin", as("ADMIN", "99999999-9999-4999-8999-999999999999"), shoppingListRouter)
        .use("/as-shipper", as("SHIPPER", shipper), shoppingListRouter)
        .use("/as-other", as("SHIPPER", otherShipper), shoppingListRouter)
        .use("/as-user", as("USER", "33333333-3333-4333-8333-333333333333"), shoppingListRouter)
        .use(errorHandler)
        .listen(0, "127.0.0.1", () => resolve(made));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const realFetch = globalThis.fetch;
    // Calls to this test server go through; the auth-service account check and the photo storage are stubbed.
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      const text = String(url);
      if (text.startsWith(base)) return realFetch(url, init);
      if (text.includes("/internal/shippers/")) return new Response(JSON.stringify({ active: true }), { status: 200 });
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xdb]), { status: 200 });
    }));
    mocks.prisma.purchase.findFirst.mockResolvedValue({ deliveryPhotoFile: FILE, status: "DELIVERED", shipperId: shipper });
    mocks.prisma.deliveryPhotoLog.findMany.mockResolvedValue([{ orderId, shipperId: shipper }]);
    try {
      const admin = await fetch(`${base}/as-admin/admin/orders/${orderId}/delivery-photo`);
      expect(admin.status).toBe(200);
      expect(admin.headers.get("content-type")).toMatch(/image\/jpeg/);
      expect(admin.headers.get("cache-control")).toBe("private, no-store");
      expect((await fetch(`${base}/as-shipper/admin/orders/${orderId}/delivery-photo`)).status).toBe(403);
      expect((await fetch(`${base}/as-user/admin/orders/${orderId}/delivery-photo`)).status).toBe(403);
      // The owning shipper (who took it) may view it; another shipper and customers may not.
      const own = await fetch(`${base}/as-shipper/shipper/orders/${orderId}/delivery-photo`);
      expect(own.status).toBe(200);
      expect(own.headers.get("cache-control")).toBe("private, no-store");
      expect((await fetch(`${base}/as-other/shipper/orders/${orderId}/delivery-photo`)).status).toBe(404);
      expect((await fetch(`${base}/as-user/shipper/orders/${orderId}/delivery-photo`)).status).toBe(403);
      expect((await fetch(`${base}/as-admin/shipper/orders/${orderId}/delivery-photo`)).status).toBe(403);
      // Uploads: shipper accounts only; another shipper's order is 404 and nothing is stored.
      const multipart = { method: "POST", body: new Uint8Array(JPEG_BODY), headers: { "content-type": MULTIPART } };
      expect((await fetch(`${base}/as-user/shipper/orders/${orderId}/delivery-photo`, multipart)).status).toBe(403);
      expect((await fetch(`${base}/as-admin/shipper/orders/${orderId}/delivery-photo`, multipart)).status).toBe(403);
      mocks.prisma.purchase.findFirst.mockResolvedValue({ id: orderId, status: "SHIPPING", shipperId: otherShipper, deliveryPhotoFile: null });
      expect((await fetch(`${base}/as-shipper/shipper/orders/${orderId}/delivery-photo`, multipart)).status).toBe(404);
      expect(mocks.prisma.purchase.updateMany).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("Bản đồ pins", () => {
  const row = (id: string, status: string, shipperId: string | null, latitude: number | null = 10.77, longitude: number | null = 106.7) =>
    ({ id, status, shipperId, deliveryAddress: `Địa chỉ ${id}`, latitude, longitude, codAmount: 100000, purchasedAt: new Date("2026-11-29T01:00:00Z") });

  it("own SHIPPING orders (orange) and PENDING orders (grey) only: never another shipper's, finished ones, or ones without a position", () => {
    const pins = mapPins([
      row("mine", "SHIPPING", shipper),
      row("theirs", "SHIPPING", otherShipper),
      row("waiting", "PENDING", null),
      row("done", "DELIVERED", shipper),
      row("failed", "FAILED", shipper),
      row("nowhere", "PENDING", null, null, null),
    ], shipper);
    expect(pins.map((pin) => [pin.id, pin.kind])).toEqual([["mine", "mine"], ["waiting", "pending"]]);
    // Address, COD and distance only: no receiver data.
    expect(Object.keys(pins[0]).sort()).toEqual(["codAmount", "deliveryAddress", "distanceKm", "id", "kind", "latitude", "longitude"]);
  });

  it("with the shipper's position: distances, nearby waiting orders only (nearest first); own orders always shown", () => {
    const origin = { latitude: 10.77, longitude: 106.7 };
    const pins = mapPins([
      row("far-mine", "SHIPPING", shipper, 11.5, 106.7),
      row("near", "PENDING", null, 10.775, 106.7),
      row("nearer", "PENDING", null, 10.771, 106.7),
      row("far", "PENDING", null, 11.5, 106.7),
    ], shipper, origin);
    expect(pins.map((pin) => pin.id)).toEqual(["far-mine", "nearer", "near"]);
    expect(pins[0].distanceKm).toBeGreaterThan(MAP_NEARBY_KM);
    expect(pins[1].distanceKm).toBeLessThan(pins[2].distanceKm as number);
  });
});

describe("Tiền thu = that shipper's row in Doanh thu (same period, same rule)", () => {
  const at = (iso: string) => new Date(iso);
  const orders: DeliveredOrder[] = [
    { id: "a", codAmount: 186000, deliveredAt: at("2026-11-29T02:00:00Z"), shipperId: shipper, receiverName: "Lan" },
    { id: "b", codAmount: 54000, deliveredAt: at("2026-11-29T09:30:00Z"), shipperId: shipper, receiverName: "Minh" },
    { id: "c", codAmount: 99000, deliveredAt: at("2026-11-29T04:00:00Z"), shipperId: otherShipper, receiverName: "Hoa" },
    { id: "d", codAmount: 12000, deliveredAt: at("2026-11-29T05:00:00Z"), shipperId: null, receiverName: null },
  ];

  it("total, count and deliveries equal the admin report's row for this shipper; other shippers never included", () => {
    const admin = reconcile(orders).shippers.find((row) => row.shipperId === shipper);
    const mine = shipperCashOf(orders, shipper);
    expect(mine.total).toBe(admin?.amount);
    expect(mine.orders).toBe(admin?.orders);
    expect(mine.total).toBe(240000);
    expect(mine.deliveries.map((delivery) => delivery.id)).toEqual(["b", "a"]);
    expect(mine.deliveries.every((delivery) => ["a", "b"].includes(delivery.id))).toBe(true);
    expect(shipperCashOf(orders, "55555555-5555-4555-8555-555555555555")).toEqual({ total: 0, orders: 0, deliveries: [] });
  });

  it("periods are Vietnam days: 00:30 on 30/11 in Vietnam belongs to 30/11, not 29/11", () => {
    const now = at("2026-11-29T17:30:00Z"); // 00:30 on 30/11 in Vietnam
    const today = periodRange("today", 0, now);
    expect(today.firstDay).toBe("2026-11-30");
    expect(periodRange("today", -1, now).firstDay).toBe("2026-11-29");
    expect(periodRange("7d", 0, now)).toMatchObject({ firstDay: "2026-11-24", lastDay: "2026-11-30" });
    expect(periodRange("month", 0, now)).toMatchObject({ firstDay: "2026-11-01", lastDay: "2026-11-30" });
  });
});
