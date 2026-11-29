import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** In-memory orders + OrderHide rows: enough of Prisma for list() and hide(). */
type Row = Record<string, any> & { id: string; familyId: string; status: string };
const db = vi.hoisted(() => ({ orders: [] as Row[], hides: [] as Array<{ purchaseId: string; userId: string }> }));
const match = (row: Record<string, any>, where: Record<string, any>): boolean => Object.entries(where).every(([key, value]) => {
  if (key === "OR") return (value as Array<Record<string, any>>).some((entry) => match(row, entry));
  if (value && typeof value === "object" && "not" in value) return (row[key] ?? null) !== value.not;
  if (value && typeof value === "object" && "in" in value) return value.in.includes(row[key]);
  if (value && typeof value === "object" && "gte" in value) return row[key] != null && new Date(row[key]) >= value.gte;
  return (row[key] ?? null) === value;
});
const prisma = vi.hoisted(() => ({
  purchase: {
    findMany: vi.fn(async ({ where }: { where: Record<string, any> }) => db.orders.filter((row) => match(row, where)).map((row) => ({ ...row, items: [] }))),
  },
  orderHide: {
    findMany: vi.fn(async ({ where }: { where: { userId: string; purchaseId: { in: string[] } } }) => db.hides.filter((row) => row.userId === where.userId && where.purchaseId.in.includes(row.purchaseId))),
    createMany: vi.fn(async ({ data }: { data: Array<{ purchaseId: string; userId: string }> }) => {
      let count = 0;
      for (const row of data) if (!db.hides.some((hide) => hide.purchaseId === row.purchaseId && hide.userId === row.userId)) { db.hides.push(row); count += 1; }
      return { count };
    }),
  },
  deliveryPhotoLog: { findMany: vi.fn(async () => []) },
}));
vi.mock("../lib/prisma", () => ({ prisma }));
vi.mock("axios", () => ({ default: { get: vi.fn(async () => ({ data: { items: [] } })), post: vi.fn() } }));

import { finalStatusAt, isListed, listCutoff, ORDER_LIST_VISIBLE_DAYS, sortOrderList } from "./order-list";
import { OrdersService } from "./orders.service";

const familyId = "11111111-1111-4111-8111-111111111111";
const otherFamilyId = "22222222-2222-4222-8222-222222222222";
const me = "33333333-3333-4333-8333-333333333333";
const sister = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-12-10T05:00:00.000Z"); // 12:00 in Vietnam, 10/12
let next = 0;
const order = (status: string, purchasedAt: string, extra: Record<string, unknown> = {}): Row => {
  next += 1;
  return { id: `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`, familyId, buyerUserId: me, status, purchasedAt: new Date(purchasedAt), updatedAt: new Date(purchasedAt), ...extra };
};

beforeEach(() => { db.orders = []; db.hides = []; next = 0; });

describe("order list rules", () => {
  it(`keeps finished orders ${ORDER_LIST_VISIBLE_DAYS} Vietnam days after their final status, then hides them`, () => {
    expect(ORDER_LIST_VISIBLE_DAYS).toBe(7);
    // Cutoff for 10/12 (VN): 00:00 VN on 3/12 = 2/12 17:00 UTC.
    expect(listCutoff(NOW).toISOString()).toBe("2026-12-02T17:00:00.000Z");
    const deliveredAt = (iso: string) => ({ id: "x", status: "DELIVERED", purchasedAt: iso, deliveredAt: iso });
    expect(isListed(deliveredAt("2026-12-02T17:00:00.000Z"), NOW)).toBe(true); // 3/12 00:00 VN: still listed
    expect(isListed(deliveredAt("2026-12-02T16:59:59.000Z"), NOW)).toBe(false); // 2/12 23:59:59 VN: gone
    expect(isListed({ id: "y", status: "CANCELLED", purchasedAt: "2026-11-01T00:00:00Z", cancelledAt: "2026-12-09T00:00:00Z" }, NOW)).toBe(true);
    expect(isListed({ id: "z", status: "FAILED", purchasedAt: "2026-11-01T00:00:00Z", failedAt: "2026-11-20T00:00:00Z" }, NOW)).toBe(false);
    // Active orders never leave, however old.
    expect(isListed({ id: "p", status: "PENDING", purchasedAt: "2026-01-01T00:00:00Z" }, NOW)).toBe(true);
    expect(isListed({ id: "s", status: "SHIPPING", purchasedAt: "2026-01-01T00:00:00Z" }, NOW)).toBe(true);
    // Older rows without the final timestamp: their last update.
    expect(finalStatusAt({ id: "o", status: "DELIVERED", purchasedAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-08T00:00:00Z" })?.toISOString()).toBe("2026-12-08T00:00:00.000Z");
  });

  it("sorts PENDING, then SHIPPING, then finished; newest first in each group", () => {
    const rows = [
      { id: "d-old", status: "DELIVERED", purchasedAt: "2026-12-01T00:00:00Z" },
      { id: "s-new", status: "SHIPPING", purchasedAt: "2026-12-09T00:00:00Z" },
      { id: "p-old", status: "PENDING", purchasedAt: "2026-12-05T00:00:00Z" },
      { id: "c-new", status: "CANCELLED", purchasedAt: "2026-12-08T00:00:00Z" },
      { id: "p-new", status: "PENDING", purchasedAt: "2026-12-09T10:00:00Z" },
      { id: "s-old", status: "SHIPPING", purchasedAt: "2026-12-02T00:00:00Z" },
    ];
    expect(sortOrderList(rows).map((row) => row.id)).toEqual(["p-new", "p-old", "s-new", "s-old", "c-new", "d-old"]);
  });
});

describe("OrdersService.list / hide", () => {
  it("lists in that order and leaves out finished orders older than 7 days", async () => {
    const fresh = order("DELIVERED", "2026-12-08T00:00:00Z", { deliveredAt: new Date("2026-12-09T00:00:00Z") });
    const stale = order("DELIVERED", "2026-11-20T00:00:00Z", { deliveredAt: new Date("2026-11-21T00:00:00Z") });
    const pending = order("PENDING", "2026-12-01T00:00:00Z");
    const shipping = order("SHIPPING", "2026-12-09T00:00:00Z");
    db.orders.push(fresh, stale, pending, shipping);
    const listed = await OrdersService.list(familyId, { userId: me, now: NOW });
    expect(listed.items.map((row: { id: string }) => row.id)).toEqual([pending.id, shipping.id, fresh.id]);
    expect(listed.total).toBe(3);
    expect(db.orders).toHaveLength(4); // nothing deleted
  });

  it("'Ẩn': only finished orders of the caller's family, for the caller only; idempotent", async () => {
    const delivered = order("DELIVERED", "2026-12-08T00:00:00Z", { deliveredAt: new Date("2026-12-09T00:00:00Z") });
    const cancelled = order("CANCELLED", "2026-12-07T00:00:00Z", { cancelledAt: new Date("2026-12-07T01:00:00Z") });
    const pending = order("PENDING", "2026-12-09T00:00:00Z");
    const shipping = order("SHIPPING", "2026-12-09T00:00:00Z");
    const foreign = { ...order("DELIVERED", "2026-12-08T00:00:00Z", { deliveredAt: new Date("2026-12-09T00:00:00Z") }), familyId: otherFamilyId };
    db.orders.push(delivered, cancelled, pending, shipping, foreign);

    const result = await OrdersService.hide(familyId, me, [delivered.id, pending.id, shipping.id, foreign.id, delivered.id]);
    expect(result.hidden).toEqual([delivered.id]);
    expect(result.refused.sort()).toEqual([pending.id, shipping.id, foreign.id].sort());
    expect(db.hides).toEqual([{ purchaseId: delivered.id, userId: me }]);
    // Twice: nothing new.
    await OrdersService.hide(familyId, me, [delivered.id]);
    expect(db.hides).toHaveLength(1);

    const mine = await OrdersService.list(familyId, { userId: me, now: NOW });
    expect(mine.items.map((row: { id: string }) => row.id)).toEqual([pending.id, shipping.id, cancelled.id]);
    // Another member of the family still sees it.
    const hers = await OrdersService.list(familyId, { userId: sister, now: NOW });
    expect(hers.items.map((row: { id: string }) => row.id)).toEqual([pending.id, shipping.id, delivered.id, cancelled.id]);
  });
});

describe("only the Đơn hàng list is affected", () => {
  const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8");
  it("Chi tiêu, admin Doanh thu / Đơn hàng and the shipper's Tiền thu never read hides or the 7-day rule", () => {
    for (const file of ["spending.service.ts", "revenue.service.ts", "admin-orders.service.ts"]) {
      const text = read(file);
      expect(text, file).not.toMatch(/orderHide|OrderHide|listedWhere|isListed|order-list/);
    }
    // In orders.service.ts the hide table and the 7-day rule appear only in list() and hide().
    const service = read("orders.service.ts");
    const uses = service.split("\n").filter((line) => /orderHide|listedWhere|isListed/.test(line) && !line.startsWith("import "));
    expect(uses.length).toBeGreaterThan(0);
    const listBody = service.slice(service.indexOf("static async list("), service.indexOf("static async lastDelivery("));
    for (const line of uses) expect(listBody.includes(line.trim()), line).toBe(true);
  });
});

describe("POST /orders/hide authorization", () => {
  const call = async (body: unknown, memberOf: string | null) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => (memberOf
      ? new Response(JSON.stringify({ data: { family: { id: memberOf } } }), { status: 200, headers: { "content-type": "application/json" } })
      : new Response("{}", { status: 404 }))) as typeof fetch;
    let error: { statusCode?: number } | undefined;
    let payload: unknown;
    try {
      const { ShoppingListController } = await import("../controllers/shopping-list.controller");
      const req = { body, authUser: { userId: me, token: "t" }, query: {}, params: {} } as never;
      const res = { json: (value: unknown) => { payload = value; return res; }, status: () => res } as never;
      await ShoppingListController.hideOrders(req, res, ((caught: { statusCode?: number }) => { error = caught; }) as never);
    } finally {
      globalThis.fetch = original;
    }
    return { error, payload };
  };

  it("a member of another family (or none) is refused before anything is hidden", async () => {
    const delivered = order("DELIVERED", "2026-12-08T00:00:00Z", { deliveredAt: new Date("2026-12-09T00:00:00Z") });
    db.orders.push(delivered);
    expect((await call({ familyId, orderIds: [delivered.id] }, otherFamilyId)).error?.statusCode).toBe(403);
    expect((await call({ familyId, orderIds: [delivered.id] }, null)).error?.statusCode).toBe(403);
    expect(db.hides).toEqual([]);
  });

  it("a family member hides their own family's finished orders", async () => {
    const delivered = order("DELIVERED", "2026-12-08T00:00:00Z", { deliveredAt: new Date("2026-12-09T00:00:00Z") });
    db.orders.push(delivered);
    const { error, payload } = await call({ familyId, orderIds: [delivered.id] }, familyId);
    expect(error).toBeUndefined();
    expect(payload).toEqual({ success: true, data: { hidden: [delivered.id], refused: [] } });
    expect(db.hides).toEqual([{ purchaseId: delivered.id, userId: me }]);
  });
});
