import { describe, expect, it } from "vitest";
import { createItemSchema, updateItemSchema } from "./items.validator";

describe("Kho item validation (zod 4)", () => {
  it("an update that omits quantity / unit / storage place leaves them out (no reset to 0 / PIECE / FRIDGE)", () => {
    const parsed = updateItemSchema.parse({ name: "Cà rốt" });
    expect(parsed.name).toBe("Cà rốt");
    for (const key of ["quantity", "unit", "storageLocation"]) expect(key in parsed && (parsed as Record<string, unknown>)[key] !== undefined).toBe(false);
  });
  it("the same fields are still validated when sent", () => {
    expect(updateItemSchema.safeParse({ quantity: -1 }).success).toBe(false);
    expect(updateItemSchema.safeParse({ unit: "BARREL" }).success).toBe(false);
    expect(updateItemSchema.parse({ quantity: 2, unit: "KILOGRAM" })).toMatchObject({ quantity: 2, unit: "KILOGRAM" });
  });
  it("create keeps its defaults", () => {
    expect(createItemSchema.parse({ familyId: "11111111-1111-1111-1111-111111111111", name: "Muối" })).toMatchObject({ quantity: 0, unit: "PIECE", storageLocation: "FRIDGE" });
  });
});
