import { describe, expect, it, vi } from "vitest";

// vi.mock is hoisted above the imports (no database client needed for a schema test).
vi.mock("../lib/prisma", () => ({ prisma: {} }));
import { ingredientUpdateSchema } from "./admin.route";

describe("PUT /ingredients/:id validation (zod 4)", () => {
  it("a partial update never fills omitted fields with create defaults (allergenTags is not cleared)", () => {
    const parsed = ingredientUpdateSchema.parse({ price: 12000 });
    expect(parsed).toEqual({ price: 12000 });
    expect("allergenTags" in parsed).toBe(false);
  });
  it("allergenTags sent explicitly are kept, still validated", () => {
    expect(ingredientUpdateSchema.parse({ allergenTags: ["cá"] }).allergenTags).toEqual(["cá"]);
    expect(ingredientUpdateSchema.safeParse({ allergenTags: "cá" }).success).toBe(false);
  });
});
