/** QA 2026-11, L3: a Kho quantity is capped at 1 000 000 (same as one cart line) on create, update and merge. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const prismaMock = vi.hoisted(() => ({
  purchaseApplication: { findUnique: vi.fn() },
  foodItem: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("../lib/prisma", () => ({ prisma: prismaMock }));

import { ItemsService } from "./items.service";
import { PurchasesService } from "./purchases.service";
import { addQuantitySchema, createItemSchema, updateItemSchema } from "../validators/items.validator";
import { MAX_KHO_QUANTITY } from "../lib/quantity-limit";
import { errorHandler } from "../middleware/error.middleware";

const familyId = "11111111-1111-4111-8111-111111111111";
const userId = "33333333-3333-4333-8333-333333333333";
const tx = {
  foodItem: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  inventoryLog: { create: vi.fn() },
  purchaseApplication: { create: vi.fn() },
  category: { upsert: vi.fn() },
};
const row = { id: "i1", familyId, name: "Gạo", unit: "KILOGRAM", status: "FRESH", origin: "MANUAL", quantity: 999_999, expiryDate: null, deliveryOrderId: null, deletedAt: null };

beforeEach(() => {
  vi.resetAllMocks();
  prismaMock.$transaction.mockImplementation((callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));
});

describe("Kho quantity limit", () => {
  it("create and update accept 1 000 000 and refuse more, with a Vietnamese message", () => {
    expect(createItemSchema.parse({ familyId, name: "Gạo", quantity: MAX_KHO_QUANTITY }).quantity).toBe(MAX_KHO_QUANTITY);
    const created = createItemSchema.safeParse({ familyId, name: "Gạo", quantity: 1e12 });
    expect(created.success).toBe(false);
    expect(created.error?.issues[0].message).toBe("Số lượng tối đa là 1.000.000.");
    expect(updateItemSchema.safeParse({ quantity: MAX_KHO_QUANTITY + 0.5 }).success).toBe(false);
    expect(updateItemSchema.safeParse({ quantity: MAX_KHO_QUANTITY }).success).toBe(true);
    expect(createItemSchema.safeParse({ familyId, name: "Gạo", minQuantity: 2e6 }).success).toBe(false);
    expect(addQuantitySchema.safeParse({ quantity: 2e6, unit: "KILOGRAM" }).success).toBe(false);
  });

  it("the API answers 400 with the message in `message` (the app shows it)", async () => {
    const parsed = createItemSchema.safeParse({ familyId, name: "Gạo", quantity: 1e12 });
    const sent: { status?: number; body?: { message?: string } } = {};
    const res = { status(code: number) { sent.status = code; return this; }, json(body: { message?: string }) { sent.body = body; return this; } };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    errorHandler(parsed.error as ZodError, {} as never, res as never, (() => undefined) as never);
    expect(sent.status).toBe(400);
    expect(sent.body?.message).toBe("Số lượng tối đa là 1.000.000.");
  });

  it("'Cộng thêm' that would pass the maximum is refused with 400 QUANTITY_TOO_LARGE and nothing is written", async () => {
    tx.foodItem.findFirst.mockResolvedValue(row);
    await expect(ItemsService.addQuantity("i1", familyId, { quantity: 2, unit: "KILOGRAM" }, userId))
      .rejects.toMatchObject({ statusCode: 400, code: "QUANTITY_TOO_LARGE", message: expect.stringContaining("1.000.000") });
    expect(tx.foodItem.updateMany).not.toHaveBeenCalled();
  });

  it("'Cộng thêm' up to exactly the maximum works, and the write is conditional on the stock still fitting", async () => {
    tx.foodItem.findFirst.mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, quantity: MAX_KHO_QUANTITY, category: null });
    tx.foodItem.updateMany.mockResolvedValue({ count: 1 });
    await ItemsService.addQuantity("i1", familyId, { quantity: 1, unit: "KILOGRAM" }, userId);
    expect(tx.foodItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ quantity: { lte: MAX_KHO_QUANTITY - 1 } }) }));
  });

  it("a used-up row restarts at the new quantity (its old stock does not count)", async () => {
    tx.foodItem.findFirst.mockResolvedValueOnce({ ...row, status: "CONSUMED" }).mockResolvedValueOnce({ ...row, quantity: 5, category: null });
    tx.foodItem.updateMany.mockResolvedValue({ count: 1 });
    await ItemsService.addQuantity("i1", familyId, { quantity: 5, unit: "KILOGRAM" }, userId);
    expect(tx.foodItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.not.objectContaining({ quantity: expect.anything() }) }));
  });

  it("a delivered purchase never pushes a row past the maximum: it starts a new row instead", async () => {
    prismaMock.purchaseApplication.findUnique.mockResolvedValue(null);
    prismaMock.foodItem.findUnique.mockResolvedValue(null);
    tx.foodItem.findMany.mockResolvedValue([row]);
    tx.foodItem.create.mockResolvedValue({ ...row, id: "new", quantity: 2 });
    tx.inventoryLog.create.mockResolvedValue({});
    tx.purchaseApplication.create.mockResolvedValue({});
    await PurchasesService.apply({ externalPurchaseId: "44444444-4444-4444-8444-444444444444", familyId, createdByUserId: userId, name: "Gạo", quantity: 2, unit: "KILOGRAM" });
    expect(tx.foodItem.update).not.toHaveBeenCalled();
    expect(tx.foodItem.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantity: 2 }) }));
  });

  it("a delivered purchase that fits still merges", async () => {
    prismaMock.purchaseApplication.findUnique.mockResolvedValue(null);
    prismaMock.foodItem.findUnique.mockResolvedValue(null);
    tx.foodItem.findMany.mockResolvedValue([{ ...row, quantity: 10 }]);
    tx.foodItem.update.mockResolvedValue({ ...row, quantity: 12 });
    tx.inventoryLog.create.mockResolvedValue({});
    tx.purchaseApplication.create.mockResolvedValue({});
    await PurchasesService.apply({ externalPurchaseId: "44444444-4444-4444-8444-444444444445", familyId, createdByUserId: userId, name: "Gạo", quantity: 2, unit: "KILOGRAM" });
    expect(tx.foodItem.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantity: { increment: 2 } }) }));
  });
});
