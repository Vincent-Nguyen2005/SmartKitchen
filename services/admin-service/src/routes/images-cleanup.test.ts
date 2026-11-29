/** QA 2026-11, L4: deleting a recipe or a catalog ingredient removes its uploaded image (row and file). */
import "express-async-errors";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  masterIngredient: { findUnique: vi.fn(), delete: vi.fn(), count: vi.fn() },
  recipeImage: { findUnique: vi.fn(), deleteMany: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(),
}));
const usageMock = vi.hoisted(() => ({ check: vi.fn(), removePromotion: vi.fn() }));
vi.mock("../lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../lib/ingredient-usage", async (importOriginal) => ({ ...(await importOriginal<object>()), ingredientUsage: usageMock }));

import adminRouter from "./admin.route";
import recipeImageRouter from "./recipe-image.route";
import { errorHandler } from "../middleware/error-handler";

const dir = mkdtempSync(path.join(tmpdir(), "admin-uploads-"));
process.env.ADMIN_UPLOAD_DIR = dir;
const KEY = "k".repeat(40);
process.env.INTERNAL_API_KEY = KEY;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const app = express().use(express.json()).use(recipeImageRouter).use(adminRouter).use(errorHandler);
const admin = (test: request.Test) => test.set("x-user-id", "admin-1").set("x-user-role", "ADMIN");
const fileName = (n: number) => `${String(n).repeat(32).slice(0, 32)}.jpg`;
const put = async (name: string) => {
  const { catalogImagePath } = await import("../lib/catalog-image");
  const full = catalogImagePath(name);
  await import("node:fs/promises").then((fs) => fs.mkdir(path.dirname(full), { recursive: true }));
  writeFileSync(full, "jpeg");
  return full;
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (run: (tx: typeof prismaMock) => unknown) => run(prismaMock));
  prismaMock.auditLog.create.mockResolvedValue({});
  usageMock.check.mockResolvedValue({ inUse: false, reasons: [], promotionExists: false });
  prismaMock.masterIngredient.count.mockResolvedValue(0);
});

describe("recipe deleted → POST /internal/recipe-images/forget", () => {
  it("removes the recipe's RecipeImage row and its file", async () => {
    const name = fileName(1);
    const full = await put(name);
    prismaMock.recipeImage.findUnique.mockResolvedValue({ fileName: name, recipeId: "r1" });
    prismaMock.recipeImage.deleteMany.mockResolvedValue({ count: 1 });
    const response = await request(app).post("/internal/recipe-images/forget").set("x-api-key", KEY).send({ recipeId: "r1" });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ removed: true });
    expect(prismaMock.recipeImage.deleteMany).toHaveBeenCalledWith({ where: { fileName: name } });
    expect(existsSync(full)).toBe(false);
  });

  it("is idempotent for a recipe without an uploaded image", async () => {
    prismaMock.recipeImage.findUnique.mockResolvedValue(null);
    const response = await request(app).post("/internal/recipe-images/forget").set("x-api-key", KEY).send({ recipeId: "r2" });
    expect(response.body).toEqual({ removed: false });
    expect(prismaMock.recipeImage.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong internal key and a missing recipeId", async () => {
    expect((await request(app).post("/internal/recipe-images/forget").send({ recipeId: "r1" })).status).toBe(401);
    expect((await request(app).post("/internal/recipe-images/forget").set("x-api-key", "x".repeat(40)).send({ recipeId: "r1" })).status).toBe(401);
    expect((await request(app).post("/internal/recipe-images/forget").set("x-api-key", KEY).send({})).status).toBe(400);
    expect(prismaMock.recipeImage.findUnique).not.toHaveBeenCalled();
  });
});

describe("DELETE /ingredients/:id removes its uploaded photo", () => {
  const stored = { id: "i1", name: "QA Muối", isActive: false, discountPercent: null, promoEndDate: null };

  it("an uploaded photo file is removed with the ingredient", async () => {
    const name = fileName(2);
    const full = await put(name);
    prismaMock.masterIngredient.findUnique.mockResolvedValue({ ...stored, imageUrl: `/api/admin/catalog/images/${name}` });
    prismaMock.masterIngredient.delete.mockResolvedValue(stored);
    expect((await admin(request(app).delete("/ingredients/i1"))).status).toBe(204);
    expect(existsSync(full)).toBe(false);
  });

  it("a file another ingredient still shows is kept; a pasted link is never touched", async () => {
    const name = fileName(3);
    const full = await put(name);
    prismaMock.masterIngredient.findUnique.mockResolvedValue({ ...stored, imageUrl: `/api/admin/catalog/images/${name}` });
    prismaMock.masterIngredient.delete.mockResolvedValue(stored);
    prismaMock.masterIngredient.count.mockResolvedValue(1);
    expect((await admin(request(app).delete("/ingredients/i1"))).status).toBe(204);
    expect(existsSync(full)).toBe(true);

    prismaMock.masterIngredient.findUnique.mockResolvedValue({ ...stored, imageUrl: "https://example.test/muoi.jpg" });
    expect((await admin(request(app).delete("/ingredients/i1"))).status).toBe(204);
    expect(prismaMock.masterIngredient.count).toHaveBeenCalledTimes(1);
  });

  it("nothing is removed when the delete is refused (in use)", async () => {
    const name = fileName(4);
    const full = await put(name);
    prismaMock.masterIngredient.findUnique.mockResolvedValue({ ...stored, imageUrl: `/api/admin/catalog/images/${name}` });
    usageMock.check.mockResolvedValue({ inUse: true, reasons: ["có trong giỏ hàng"], promotionExists: false });
    expect((await admin(request(app).delete("/ingredients/i1"))).status).toBe(409);
    expect(existsSync(full)).toBe(true);
  });
});
