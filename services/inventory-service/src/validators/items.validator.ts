import { z } from "zod";
import { PIECE_WORDS } from "../lib/unit-label";
import { KHO_QUANTITY_TOO_LARGE_MESSAGE, MAX_KHO_QUANTITY } from "../lib/quantity-limit";

/** A Kho quantity: finite, >= 0, at most MAX_KHO_QUANTITY (same cap as the cart). */
const khoQuantity = () => z.number().finite().min(0).max(MAX_KHO_QUANTITY, KHO_QUANTITY_TOO_LARGE_MESSAGE);

const UnitEnum = z.enum([
  "GRAM",
  "KILOGRAM",
  "MILLILITER",
  "LITER",
  "PIECE",
  "PACK",
  "BOTTLE",
  "CAN",
  "BOX",
]);
const StorageLocationEnum = z.enum(["FRIDGE", "FREEZER", "PANTRY", "COUNTER"]);
const ItemStatusEnum = z.enum([
  "FRESH",
  "NEAR_EXPIRY",
  "EXPIRED",
  "CONSUMED",
  "DISCARDED",
]);

export const createItemSchema = z.object({
  familyId: z.string().guid(),
  name: z.string().trim().min(1, "Name is required").max(100),
  description: z.string().max(500).optional(),
  quantity: khoQuantity().default(0),
  unit: UnitEnum.default("PIECE"),
  /** PIECE only: "quả", "trái", "bìa", "nải" ("cái" / null = the plain word); ignored for other units. */
  unitLabel: z.enum(PIECE_WORDS).nullable().optional(),
  minQuantity: khoQuantity().optional(),
  categoryId: z.string().guid().optional(),
  /** Free-text group ("Nhóm"), e.g. "Rau củ"; the matching category is created on first use. */
  categoryName: z.string().trim().min(1).max(50).optional(),
  storageLocation: StorageLocationEnum.default("FRIDGE"),
  expiryDate: z
    .string()
    .datetime()
    .optional()
    .transform((v) => (v ? new Date(v) : undefined)),
  imageUrl: z.string().url().optional(),
  barcode: z.string().trim().regex(/^\d{8,14}$/, "Barcode must contain 8 to 14 digits").optional(),
});

// zod 4 keeps .default() inside .partial(): without these overrides an update that omits quantity / unit / storage
// place would reset them to 0 / PIECE / FRIDGE (quantity 0 even marks the row used up). Same constraints, no default.
export const updateItemSchema = createItemSchema.omit({ familyId: true, expiryDate: true }).extend({
  quantity: khoQuantity(),
  unit: UnitEnum,
  storageLocation: StorageLocationEnum,
}).partial().extend({
  expiryDate: z.string().datetime().nullable().optional().transform((value) => value === undefined ? undefined : value === null ? null : new Date(value)),
  status: ItemStatusEnum.optional(),
}).strict().refine((data) => Object.keys(data).length > 0, {
  message: "At least one field is required",
});

/** GET /items/match: catalog product and existing Kho rows for a name (before creating). */
export const matchItemQuerySchema = z.object({
  familyId: z.string().guid(),
  name: z.string().trim().min(1).max(100),
  unit: UnitEnum.default("PIECE"),
});

/** POST /items/:id/add ("Cộng thêm"): quantity in the item's own unit; optional expiry of the added stock. */
export const addQuantitySchema = z.object({
  quantity: z.number().finite().positive().max(MAX_KHO_QUANTITY, KHO_QUANTITY_TOO_LARGE_MESSAGE),
  unit: UnitEnum,
  expiryDate: z.string().datetime().optional().transform((value) => (value ? new Date(value) : undefined)),
});

export const listItemsQuerySchema = z.object({
  familyId: z.string().guid(),
  categoryId: z.string().guid().optional(),
  status: ItemStatusEnum.optional(),
  storageLocation: StorageLocationEnum.optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const catalogSearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(80),
});

export const consumeItemSchema = z.object({
  quantity: z.number().finite().positive(),
}).strict();

/** zod 4 types an optional field with a transform as a required key (undefined when absent): keep it optional. */
type OptionalExpiry<T> = Omit<T, "expiryDate"> & { expiryDate?: T extends { expiryDate: infer E } ? E : never };
export type CreateItemInput = OptionalExpiry<z.infer<typeof createItemSchema>>;
export type UpdateItemInput = OptionalExpiry<z.infer<typeof updateItemSchema>>;
export type ListItemsQuery = z.infer<typeof listItemsQuerySchema>;

export const itemScopeQuerySchema = z.object({ familyId: z.string().guid() });
