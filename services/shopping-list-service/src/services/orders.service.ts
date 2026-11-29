import { randomUUID } from "node:crypto";
import axios from "axios";
import { geocodeAddress, type GeoPoint } from "./geocode.service";
import { photoTakers, shipperDeliveryPhotoView, shipperMaySeePhoto } from "./delivery-photo-view";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/app-error";
import { LIST_STATUS } from "../lib/constants";
import { normalizedName } from "./shopping-list.service";
import { lineTotalOf, paidUnitPrice, type CatalogInfo } from "./spending.service";
import { applyPromotions, type PromotionResult } from "./checkout-promotion";
import { PromotionsService } from "./promotions.service";
import { FINISHED_STATUSES, isListed, listedWhere, sortOrderList } from "./order-list";

/** Upper bound of the listed set (active orders + one week of finished ones). */
const MAX_LISTED_ORDERS = 500;

/**
 * Đi chợ delivery orders, paid cash on delivery (COD).
 * - place (customer, "Đặt hàng"): the cart lines become one PENDING order (price snapshots, subtotal = sum of rounded
 *   line totals, the automatic checkout promotion (checkout-promotion.ts), total = subtotal − discount = COD amount);
 *   Kho gets "Đang giao" rows for them first (inventory-service), so a failed Kho call leaves the cart untouched. The
 *   lines leave the cart (they are linked to the order). preview: the same computation without writing anything.
 * - cancel (any member of the family, only while PENDING) → CANCELLED; Kho's "Đang giao" rows are removed.
 * - accept (SHIPPER, PENDING → SHIPPING, assigns the shipper), deliver (that shipper, SHIPPING → DELIVERED: the lines
 *   become normal Kho rows with expiry = delivery day + shelf life), fail (that shipper, SHIPPING → FAILED with a
 *   reason; Kho rows removed).
 * Transitions are enforced with conditional updates (status in the WHERE), so races cannot skip a state, and every
 * call is idempotent: repeating the same transition answers the order and re-runs its Kho step.
 */
export const INVENTORY_API_URL = process.env.INVENTORY_API_URL || (process.env.NODE_ENV === "production" ? "http://inventory-service:4003" : "http://localhost:4003");
export const PURCHASE_SYNC_API_KEY = process.env.PURCHASE_SYNC_API_KEY || (process.env.NODE_ENV === "production" ? "" : "dev-only-purchase-sync-key-change-me");
const VN_OFFSET_MS = 7 * 3_600_000;

export type OrderStatus = "PENDING" | "SHIPPING" | "DELIVERED" | "CANCELLED" | "FAILED";
export type DeliveryInput = { address: string; latitude?: number | null; longitude?: number | null; receiverName: string; receiverPhone: string; note?: string | null };
export type OrderLineExtras = { id: string; categoryName?: string; shelfLifeDays?: number };

/** Vietnamese mobile / landline numbers: 0xxxxxxxxx or +84xxxxxxxxx (10 digits after the leading 0). */
/** Checkout geocoding (replaceable in tests). */
let geocode: (address: string) => Promise<GeoPoint | null> = (address) => geocodeAddress(address);
export const setGeocoder = (next: ((address: string) => Promise<GeoPoint | null>) | null): void => { geocode = next ?? ((address) => geocodeAddress(address)); };

export const VN_PHONE = /^(?:\+84|84|0)(?:3|5|7|8|9|2\d)\d{8}$/;
export const normalizePhone = (value: string): string => value.replace(/[\s.-]/g, "");

/** Vietnam day (YYYY-MM-DD) of `date` plus `days`. */
export const vnDayPlus = (date: Date, days: number): string => {
  const shifted = new Date(date.getTime() + VN_OFFSET_MS);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
};

export const inventory = async (path: string, body: unknown): Promise<void> => {
  try {
    const response = await axios.post(`${INVENTORY_API_URL}/api/inventory/internal${path}`, body, { headers: { "x-internal-api-key": PURCHASE_SYNC_API_KEY }, timeout: 10_000 });
    if (response.data?.success !== true) throw new Error("rejected");
  } catch {
    throw new AppError(503, "INVENTORY_SYNC_FAILED", "Kho could not be updated. Try again.");
  }
};

const AUTH_SERVICE_URL = () => (process.env.AUTH_SERVICE_URL || (process.env.NODE_ENV === "production" ? "http://auth-service:4001" : "http://localhost:4001")).replace(/\/+$/, "");
const NOTIFICATION_SERVICE_URL = () => (process.env.NOTIFICATION_SERVICE_URL || (process.env.NODE_ENV === "production" ? "http://notification-service:4010" : "http://localhost:4010")).replace(/\/+$/, "");

/** Distance in km between two points (haversine). */
export const distanceKm = (from: { latitude: number; longitude: number }, to: { latitude: number; longitude: number }): number => {
  const rad = (value: number) => (value * Math.PI) / 180;
  const dLat = rad(to.latitude - from.latitude);
  const dLng = rad(to.longitude - from.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

/** Thông báo feed rows for the buyer when the order moves (in-app only, no push); one per order and status. */
export const ORDER_NOTICES: Partial<Record<OrderStatus, (reason: string | null) => { title: string; body: string }>> = {
  // Only after an admin's "Gỡ người giao" (placing an order sends no notice): the order waits for another shipper.
  PENDING: () => ({ title: "Đơn hàng đang chờ người giao khác", body: "Người giao trước không tiếp tục được; đơn đã quay lại hàng chờ và sẽ sớm có người nhận." }),
  SHIPPING: () => ({ title: "Đơn hàng đang được giao", body: "Người giao hàng đã nhận đơn và đang trên đường giao." }),
  DELIVERED: () => ({ title: "Đơn hàng đã giao thành công", body: "Các món đã được thêm vào Kho của gia đình." }),
  FAILED: (reason) => ({ title: `Đơn hàng không giao được: ${reason ?? "không rõ lý do"}`, body: "Các món \"Đang giao\" đã được bỏ khỏi Kho. Bạn có thể đặt lại." }),
  CANCELLED: () => ({ title: "Đơn hàng đã hủy", body: "Các món \"Đang giao\" đã được bỏ khỏi Kho." }),
};
/** One Thông báo row per order: every status change replaces it (latest status, unread again, moved to the top). */
export const orderNoticeKey = (orderId: string): string => `order:${orderId}`;
export const notifyBuyer = async (order: { id: string; buyerUserId: string | null; status: string; failReason: string | null }): Promise<void> => {
  const notice = ORDER_NOTICES[order.status as OrderStatus];
  const key = process.env.INTERNAL_API_KEY;
  if (!notice || !order.buyerUserId || !key) return;
  const { title, body } = notice(order.failReason);
  try {
    await axios.post(`${NOTIFICATION_SERVICE_URL()}/internal/notifications`, {
      userId: order.buyerUserId, type: "SYSTEM", title, body,
      data: { type: "order", orderId: order.id, status: order.status },
      // One row per order, replaced on each status change; a retry with the same text changes nothing.
      dedupeKey: orderNoticeKey(order.id),
      replace: true,
    }, { headers: { "x-api-key": key }, timeout: 5000 });
  } catch {
    console.warn(JSON.stringify({ event: "order_notice_failed", status: order.status }));
  }
};

/** Shipper name and phone (auth-service), for the family once an order is on its way. */
export const shipperProfiles = async (ids: string[]): Promise<Map<string, { name: string | null; phone: string | null; avatarUrl: string | null }>> => {
  const profiles = new Map<string, { name: string | null; phone: string | null; avatarUrl: string | null }>();
  const key = process.env.INTERNAL_API_KEY;
  if (ids.length === 0 || !key) return profiles;
  try {
    const response = await axios.post(`${AUTH_SERVICE_URL()}/internal/admin/users/profiles`, { ids: [...new Set(ids)] }, { headers: { "x-api-key": key }, timeout: 5000 });
    for (const item of (response.data?.items ?? []) as Array<{ id: string; name: string | null; phone?: string | null; avatarUrl?: string | null }>) profiles.set(item.id, { name: item.name, phone: item.phone ?? null, avatarUrl: item.avatarUrl ?? null });
  } catch {
    // The list still shows, only without the shipper's name and phone.
  }
  return profiles;
};

type ShipperLine = { name: string; quantity: number; unit: string; unitLabel: string | null; paidUnitPrice: number | null; unitPrice: number | null; discountPercent: number | null; lineTotal: number | null };
type ShipperOrderRow = {
  subtotal?: number; promotionName?: string | null; discountAmount?: number;
  id: string; status: string; purchasedAt: Date; shippingAt: Date | null; deliveredAt: Date | null; failedAt: Date | null; failReason: string | null; shipperId: string | null;
  deliveryAddress: string | null; latitude: number | null; longitude: number | null; receiverName: string | null; receiverPhone: string | null; note: string | null;
  paymentMethod: string; codAmount: number; itemCount: number; items: ShipperLine[];
  deliveryPhotoAt?: Date | null;
  deliveryPhotoFile?: string | null;
};
/**
 * What a shipper sees: delivery data and a receipt (unit price after discount, original price when discounted, line
 * total, COD amount). No family, buyer or other user data.
 */
export const shipperOrderView = (order: ShipperOrderRow, origin?: { latitude: number; longitude: number } | null) => ({
  id: order.id, status: order.status, orderedAt: order.purchasedAt.toISOString(),
  shippingAt: order.shippingAt?.toISOString() ?? null, deliveredAt: order.deliveredAt?.toISOString() ?? null,
  failedAt: order.failedAt?.toISOString() ?? null, failReason: order.failReason,
  deliveryAddress: order.deliveryAddress, latitude: order.latitude, longitude: order.longitude,
  distanceKm: origin && order.latitude !== null && order.longitude !== null ? Math.round(distanceKm(origin, { latitude: order.latitude, longitude: order.longitude }) * 10) / 10 : null,
  receiverName: order.receiverName, receiverPhone: order.receiverPhone, note: order.note,
  paymentMethod: order.paymentMethod, codAmount: order.codAmount, itemCount: order.itemCount,
  // Receipt: "Khuyến mãi" row before "Tổng tiền cần thu" when the order had a promotion.
  subtotal: order.subtotal ?? order.codAmount, promotionName: order.promotionName ?? null, discountAmount: order.discountAmount ?? 0,
  // Set per caller by withOwnPhotos: only the owning shipper's own photo (never another shipper's, never customers).
  hasDeliveryPhoto: false,
  deliveryPhoto: null as { url: string; takenAt: string | null } | null,
  items: order.items.map((line) => ({
    name: line.name, quantity: line.quantity, unit: line.unit, unitLabel: line.unitLabel,
    unitPrice: line.paidUnitPrice,
    originalUnitPrice: line.discountPercent && line.unitPrice !== null && line.paidUnitPrice !== null && line.unitPrice > line.paidUnitPrice ? line.unitPrice : null,
    lineTotal: line.lineTotal,
  })),
});
/**
 * The caller's own proof-of-delivery photo on their order views (hasDeliveryPhoto + a shipper-route URL), only when
 * they took it themselves (delivery-photo-view.ts). Everything else stays without a photo.
 */
async function withOwnPhotos<V extends { id: string }>(rows: ShipperOrderRow[], views: V[], shipperId: string): Promise<V[]> {
  const candidates = rows.filter((row) => row.deliveryPhotoFile && row.shipperId === shipperId);
  if (candidates.length === 0) return views;
  const takers = await photoTakers(candidates.map((row) => row.id));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return views.map((view) => {
    const row = byId.get(view.id);
    const own = row ? shipperMaySeePhoto({ status: row.status, shipperId: row.shipperId, deliveryPhotoFile: row.deliveryPhotoFile ?? null }, takers.get(row.id) ?? null, shipperId) : false;
    return own && row ? { ...view, hasDeliveryPhoto: true, deliveryPhoto: shipperDeliveryPhotoView({ id: row.id, deliveryPhotoAt: row.deliveryPhotoAt ?? null }) } : view;
  });
}
const SHIPPER_ITEMS = { items: { orderBy: { createdAt: "asc" as const }, select: { name: true, quantity: true, unit: true, unitLabel: true, paidUnitPrice: true, unitPrice: true, discountPercent: true, lineTotal: true } } };
export type ShipperScope = "available" | "mine" | "history";
const HISTORY_DAYS = 30;

type LineRow = { id: string; name: string; quantity: number; unit: string; productId: string | null; groupName: string | null; unitLabel: string | null; shelfLifeDays: number | null };
const inventoryLine = (line: LineRow) => ({
  externalPurchaseId: line.id, name: line.name, quantity: line.quantity, unit: line.unit,
  ...(line.productId ? { productId: line.productId } : {}),
  ...(line.groupName ? { categoryName: line.groupName.slice(0, 50) } : {}),
  ...(line.unitLabel ? { unitLabel: line.unitLabel } : {}),
});
const LINE_SELECT = { id: true, name: true, quantity: true, unit: true, productId: true, groupName: true, unitLabel: true, shelfLifeDays: true, unitPrice: true, discountPercent: true, paidUnitPrice: true, lineTotal: true } as const;

/** Order as the family sees it (lines included). */
export const ORDER_INCLUDE = { items: { orderBy: { createdAt: "asc" as const }, select: LINE_SELECT } };
/** What a customer endpoint returns: never the proof-of-delivery photo (admins only). */
export const customerOrderView = <T extends { deliveryPhotoFile?: unknown; deliveryPhotoAt?: unknown }>(order: T): Omit<T, "deliveryPhotoFile" | "deliveryPhotoAt"> => {
  const { deliveryPhotoFile: _file, deliveryPhotoAt: _at, ...rest } = order;
  return rest;
};

/** What the checkout sheet and Giỏ hàng show (and what "Đặt hàng" re-checks). */
export const previewView = (result: PromotionResult) => ({
  subtotal: result.subtotal,
  promotion: result.promotion ? { id: result.promotion.id, name: result.promotion.name, discount: result.promotion.discount } : null,
  discount: result.promotion?.discount ?? 0,
  total: result.total,
  hint: result.hint ? { name: result.hint.name, missing: result.hint.missing, text: result.hint.text } : null,
});

/** Accept refused while the shipper still has an order being delivered (one active delivery per shipper). */
export const SHIPPER_BUSY_MESSAGE = "Bạn đang giao một đơn khác";

/** Nearby waiting orders on "Bản đồ": within this distance when the shipper's position is known. */
export const MAP_NEARBY_KM = 15;
const MAP_MAX_PENDING = 50;
type MapRow = { id: string; status: string; shipperId: string | null; deliveryAddress: string | null; latitude: number | null; longitude: number | null; codAmount: number; purchasedAt: Date };
export type MapPin = { id: string; kind: "mine" | "pending"; deliveryAddress: string | null; latitude: number; longitude: number; codAmount: number; distanceKm: number | null };
/**
 * Pins for "Bản đồ" (pure): the caller's SHIPPING orders ("mine", orange) and waiting PENDING orders ("pending", grey;
 * nearest first within MAP_NEARBY_KM when the position is known, else the oldest; at most MAP_MAX_PENDING). Nothing
 * else: no other shipper's orders, no finished orders, nothing without a position. Address, COD amount and distance
 * only (no receiver data).
 */
export function mapPins(rows: MapRow[], shipperId: string, origin?: { latitude: number; longitude: number } | null): MapPin[] {
  const pin = (row: MapRow, kind: MapPin["kind"]): MapPin => ({
    id: row.id, kind, deliveryAddress: row.deliveryAddress, latitude: row.latitude as number, longitude: row.longitude as number, codAmount: row.codAmount,
    distanceKm: origin ? Math.round(distanceKm(origin, { latitude: row.latitude as number, longitude: row.longitude as number }) * 10) / 10 : null,
  });
  const located = rows.filter((row) => row.latitude !== null && row.longitude !== null);
  const mine = located.filter((row) => row.status === "SHIPPING" && row.shipperId === shipperId).map((row) => pin(row, "mine"));
  let pending = located.filter((row) => row.status === "PENDING").map((row) => pin(row, "pending"));
  if (origin) pending = pending.filter((row) => (row.distanceKm ?? 0) <= MAP_NEARBY_KM).sort((left, right) => (left.distanceKm ?? 0) - (right.distanceKm ?? 0));
  return [...mine, ...pending.slice(0, MAP_MAX_PENDING)];
}

/**
 * My SHIPPING orders that have no position (address typed without a pin and geocoding failed): the map shows them as
 * a notice ("Đơn đang giao chưa có vị trí trên bản đồ") with the address and "Gọi", never silently missing (pure).
 */
export const unlocatedActive = (rows: Array<MapRow & { receiverName?: string | null; receiverPhone?: string | null }>, shipperId: string) =>
  rows.filter((row) => row.status === "SHIPPING" && row.shipperId === shipperId && (row.latitude === null || row.longitude === null))
    .map((row) => ({ id: row.id, deliveryAddress: row.deliveryAddress, receiverName: row.receiverName ?? null, receiverPhone: row.receiverPhone ?? null, codAmount: row.codAmount }));

export class OrdersService {
  /** The cart priced like an order (lines + the automatic promotion for this buyer). */
  private static async priceCart(familyId: string, buyerUserId: string, extras: OrderLineExtras[], catalog: Map<string, CatalogInfo & { shelfLifeDays?: number }>) {
    const list = await prisma.shoppingList.findFirst({ where: { activeFamilyId: familyId }, orderBy: { createdAt: "desc" } });
    const cart = list ? await prisma.shoppingItem.findMany({
      where: { shoppingListId: list.id, inventoryAppliedAt: null, purchaseId: null },
      orderBy: { createdAt: "asc" },
    }) : [];
    if (!list || cart.length === 0) throw new AppError(409, "CART_EMPTY", "The cart is empty.");
    const extrasById = new Map(extras.map((line) => [line.id, line]));
    const lines = cart.map((item) => {
      const info = item.productId ? catalog.get(item.productId) : undefined;
      const extra = extrasById.get(item.id);
      // The cart's price: the snapshot taken when added; else the catalog's current price (as the cart showed it).
      const unitPrice = item.unitPrice ?? (typeof info?.price === "number" ? info.price : null);
      const discountPercent = item.unitPrice !== null ? item.discountPercent : info?.discountPercent ?? null;
      const paid = unitPrice === null ? null : paidUnitPrice(unitPrice, discountPercent);
      return {
        item, unitPrice, discountPercent, paid, lineTotal: lineTotalOf(paid, item.quantity),
        groupName: info?.group ?? extra?.categoryName ?? null,
        unitLabel: info?.unitLabel ?? null,
        shelfLifeDays: info?.shelfLifeDays ?? extra?.shelfLifeDays ?? null,
      };
    });
    const rules = await PromotionsService.runningRules();
    const usage = await PromotionsService.usage(buyerUserId, rules.map((rule) => rule.id));
    const result = applyPromotions(lines.map((line) => ({ id: line.item.id, lineTotal: line.lineTotal, productId: line.item.productId, group: line.groupName })), rules, usage);
    return { list, lines, result };
  }

  /** POST /checkout/preview: Tạm tính, Khuyến mãi, Tổng thanh toán and the "Mua thêm" hint (nothing is written). */
  static async preview(familyId: string, buyerUserId: string, extras: OrderLineExtras[], catalog: Map<string, CatalogInfo & { shelfLifeDays?: number }>) {
    const { result } = await this.priceCart(familyId, buyerUserId, extras, catalog);
    return previewView(result);
  }

  /**
   * expectedTotal: the "Tổng thanh toán" the app showed. When the server's total differs (a promotion started, ended or
   * was used up, a price changed), nothing is written: 409 TOTAL_CHANGED with the new totals, for the app to show
   * before the user confirms again.
   */
  static async place(familyId: string, buyerUserId: string, delivery: DeliveryInput, extras: OrderLineExtras[], catalog: Map<string, CatalogInfo & { shelfLifeDays?: number }>, options: { expectedTotal?: number } = {}) {
    if (!buyerUserId) throw new AppError(400, "BUYER_REQUIRED", "An order needs the buyer.");
    const { list, lines, result } = await this.priceCart(familyId, buyerUserId, extras, catalog);
    if (options.expectedTotal !== undefined && options.expectedTotal !== result.total) {
      throw new AppError(409, "TOTAL_CHANGED", "Tổng tiền đã thay đổi. Kiểm tra lại rồi bấm Đặt hàng.", previewView(result));
    }
    const { subtotal, total } = result;
    // Typed address without a map pin: look it up (Nominatim, Vietnam); no result → no position, the order still goes.
    if (delivery.latitude == null || delivery.longitude == null) {
      const found = await geocode(delivery.address);
      if (found) delivery = { ...delivery, latitude: found.latitude, longitude: found.longitude };
    }
    const orderId = randomUUID();
    // Kho first ("Đang giao" rows, idempotent): if it fails nothing else was written and the cart stays.
    await inventory("/deliveries/pending", {
      orderId, familyId, createdByUserId: buyerUserId,
      lines: lines.map((line) => inventoryLine({ ...line.item, groupName: line.groupName, unitLabel: line.unitLabel, shelfLifeDays: line.shelfLifeDays })),
    });
    try {
      const order = await prisma.$transaction(async (transaction) => {
        await transaction.purchase.create({
          data: {
            id: orderId, familyId, buyerUserId, purchasedAt: new Date(), total, codAmount: total, itemCount: lines.length, status: "PENDING", paymentMethod: "COD",
            subtotal, promotionId: result.promotion?.id ?? null, promotionName: result.promotion?.name ?? null, discountAmount: result.promotion?.discount ?? 0,
            deliveryAddress: delivery.address, latitude: delivery.latitude ?? null, longitude: delivery.longitude ?? null,
            receiverName: delivery.receiverName, receiverPhone: normalizePhone(delivery.receiverPhone), note: delivery.note || null,
          },
        });
        for (const line of lines) {
          const updated = await transaction.shoppingItem.updateMany({
            where: { id: line.item.id, purchaseId: null, inventoryAppliedAt: null },
            data: {
              purchaseId: orderId, unitPrice: line.unitPrice, discountPercent: line.discountPercent, paidUnitPrice: line.paid,
              lineTotal: line.lineTotal, groupName: line.groupName, unitLabel: line.unitLabel, shelfLifeDays: line.shelfLifeDays, generatedKey: null,
              discountShare: result.shares.get(line.item.id) ?? 0,
            },
          });
          if (updated.count !== 1) throw new AppError(409, "CART_CHANGED", "The cart changed meanwhile; try again.");
        }
        const remaining = await transaction.shoppingItem.count({ where: { shoppingListId: list.id, inventoryAppliedAt: null, purchaseId: null } });
        // Everything ordered: the next add starts a fresh cart.
        if (remaining === 0) await transaction.shoppingList.update({ where: { id: list.id }, data: { status: LIST_STATUS.COMPLETED, activeFamilyId: null } });
        return transaction.purchase.findUniqueOrThrow({ where: { id: orderId }, include: ORDER_INCLUDE });
      });
      return customerOrderView(order);
    } catch (error) {
      // The order was not saved: take the "Đang giao" rows back out of Kho.
      await inventory(`/deliveries/${orderId}/cancel`, { familyId }).catch(() => undefined);
      throw error;
    }
  }

  /** The family's orders, newest first (all statuses). */
  /**
   * The customer's Đơn hàng list (order-list.ts): PENDING, then SHIPPING, then finished, newest first in each group;
   * finished orders leave it 7 Vietnam days after their final status, and those `userId` hid ("Ẩn") are left out for
   * that user only. The listed set is small (active orders + one week of finished ones), so it is sorted and paged here.
   */
  static async list(familyId: string, options: { page?: number; limit?: number; userId?: string; now?: Date } = {}) {
    const limit = Math.min(50, Math.max(1, options.limit ?? 20));
    const page = Math.max(1, options.page ?? 1);
    const listed = await prisma.purchase.findMany({ where: listedWhere(familyId, options.now), orderBy: { purchasedAt: "desc" }, take: MAX_LISTED_ORDERS, include: ORDER_INCLUDE });
    const hidden = options.userId && listed.length > 0
      ? new Set((await prisma.orderHide.findMany({ where: { userId: options.userId, purchaseId: { in: listed.map((order) => order.id) } }, select: { purchaseId: true } })).map((row) => row.purchaseId))
      : new Set<string>();
    const visible = sortOrderList(listed.filter((order) => !hidden.has(order.id) && isListed(order, options.now)));
    const total = visible.length;
    const rows = visible.slice((page - 1) * limit, page * limit);
    // The shipper's name and phone once the order is on its way (and afterwards).
    const withShipper = rows.filter((order) => order.shipperId && ["SHIPPING", "DELIVERED", "FAILED"].includes(order.status));
    const profiles = await shipperProfiles(withShipper.map((order) => order.shipperId as string));
    const items = rows.map(({ shipperId, ...order }) => {
      const profile = shipperId && withShipper.some((entry) => entry.id === order.id) ? profiles.get(shipperId) : undefined;
      return { ...customerOrderView(order), shipper: profile ? { name: profile.name, phone: profile.phone } : null };
    });
    return { items, page, limit, total };
  }

  /**
   * "Ẩn" (Đơn hàng selection): hides finished orders of this family from `userId`'s own list. Idempotent (hiding twice
   * changes nothing); other members' lists are unaffected. Active (PENDING / SHIPPING) orders and orders of another
   * family are refused, never hidden.
   */
  static async hide(familyId: string, userId: string, orderIds: string[]) {
    const ids = [...new Set(orderIds)];
    const finished = await prisma.purchase.findMany({
      where: { id: { in: ids }, familyId, buyerUserId: { not: null }, status: { in: [...FINISHED_STATUSES] } },
      select: { id: true },
    });
    const allowed = finished.map((order) => order.id);
    if (allowed.length > 0) {
      await prisma.orderHide.createMany({ data: allowed.map((purchaseId) => ({ purchaseId, userId })), skipDuplicates: true });
    }
    return { hidden: allowed, refused: ids.filter((id) => !allowed.includes(id)) };
  }

  /** The caller's last delivery details (prefill for the next order); null before their first order. */
  static async lastDelivery(familyId: string, userId: string) {
    const last = await prisma.purchase.findFirst({
      where: { familyId, buyerUserId: userId, deliveryAddress: { not: null } },
      orderBy: { purchasedAt: "desc" },
      select: { deliveryAddress: true, latitude: true, longitude: true, receiverName: true, receiverPhone: true },
    });
    return last ? { address: last.deliveryAddress, latitude: last.latitude, longitude: last.longitude, receiverName: last.receiverName, receiverPhone: last.receiverPhone } : null;
  }

  private static async orderOf(id: string, familyId?: string) {
    const order = await prisma.purchase.findFirst({ where: { id, ...(familyId ? { familyId } : {}) }, include: ORDER_INCLUDE });
    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    return order;
  }

  /** Customer: cancel while PENDING (idempotent: a cancelled order re-runs the Kho cleanup). */
  static async cancel(id: string, familyId: string) {
    const order = await this.orderOf(id, familyId);
    if (order.status !== "CANCELLED") {
      const changed = await prisma.purchase.updateMany({ where: { id, familyId, status: "PENDING" }, data: { status: "CANCELLED", cancelledAt: new Date() } });
      if (changed.count !== 1) throw new AppError(409, "ORDER_NOT_CANCELLABLE", "Only an order that has not been picked up can be cancelled.");
    }
    await inventory(`/deliveries/${id}/cancel`, { familyId });
    const cancelled = await this.orderOf(id, familyId);
    // Only on the change itself (a repeated cancel only re-runs the Kho cleanup).
    if (order.status !== "CANCELLED") await notifyBuyer(cancelled);
    return customerOrderView(cancelled);
  }

  /**
   * Shipper lists. available: PENDING orders, nearest first when the shipper's position is given (orders without a
   * position last), else oldest first. mine: the caller's SHIPPING orders, oldest first. history: the caller's
   * DELIVERED / FAILED orders of the last 30 days, newest first.
   */
  static async shipperList(shipperId: string, scope: ShipperScope, origin?: { latitude: number; longitude: number } | null) {
    const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000);
    const where = scope === "available" ? { status: "PENDING" as const, buyerUserId: { not: null } }
      : scope === "mine" ? { status: "SHIPPING" as const, shipperId }
        : { shipperId, OR: [{ status: "DELIVERED" as const, deliveredAt: { gte: since } }, { status: "FAILED" as const, failedAt: { gte: since } }] };
    const orders = await prisma.purchase.findMany({ where, orderBy: { purchasedAt: scope === "history" ? "desc" : "asc" }, take: 100, include: SHIPPER_ITEMS });
    const views = await withOwnPhotos(orders, orders.map((order) => shipperOrderView(order, origin)), shipperId);
    if (scope === "history") return views.sort((left, right) => (right.deliveredAt ?? right.failedAt ?? "").localeCompare(left.deliveredAt ?? left.failedAt ?? ""));
    if (scope === "available" && origin) return views.sort((left, right) => (left.distanceKm ?? Number.POSITIVE_INFINITY) - (right.distanceKm ?? Number.POSITIVE_INFINITY) || left.orderedAt.localeCompare(right.orderedAt));
    return views;
  }

  /** Shipper: one order (a waiting one, or one of the caller's). Another shipper's order is 404. */
  static async shipperDetail(id: string, shipperId: string, origin?: { latitude: number; longitude: number } | null) {
    const order = await prisma.purchase.findFirst({ where: { id, buyerUserId: { not: null }, OR: [{ status: "PENDING" }, { shipperId }] }, include: SHIPPER_ITEMS });
    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    return (await withOwnPhotos([order], [shipperOrderView(order, origin)], shipperId))[0];
  }

  /**
   * "Bản đồ": pins for the caller's SHIPPING orders and nearby waiting (PENDING) orders, with a position only. The
   * shipper's position (when sent) is used for the distance and the nearby filter only; it is never stored.
   */
  static async shipperMap(shipperId: string, origin?: { latitude: number; longitude: number } | null) {
    const select = { id: true, status: true, shipperId: true, deliveryAddress: true, latitude: true, longitude: true, codAmount: true, purchasedAt: true } as const;
    // My active delivery is read on its own (with or without a position), so a long list of waiting orders can never
    // push it out of the result; waiting orders need a position to be pinned.
    const [mine, pending] = await Promise.all([
      prisma.purchase.findMany({ where: { buyerUserId: { not: null }, status: "SHIPPING", shipperId }, orderBy: { purchasedAt: "asc" }, select: { ...select, receiverName: true, receiverPhone: true } }),
      prisma.purchase.findMany({ where: { buyerUserId: { not: null }, status: "PENDING", latitude: { not: null }, longitude: { not: null } }, orderBy: { purchasedAt: "asc" }, take: 300, select }),
    ]);
    return { pins: mapPins([...mine, ...pending], shipperId, origin), unlocatedActive: unlocatedActive(mine, shipperId) };
  }

  /** Hồ sơ for a shipper: their own phone (auth-service) and how many orders they delivered. */
  static async shipperProfile(shipperId: string) {
    const [delivered, profiles] = await Promise.all([
      prisma.purchase.count({ where: { shipperId, status: "DELIVERED" } }),
      shipperProfiles([shipperId]),
    ]);
    return { delivered, phone: profiles.get(shipperId)?.phone ?? null };
  }

  /** A disabled shipper's orders being delivered go back to waiting (no shipper), for another shipper to take. */
  static async releaseShipper(shipperId: string): Promise<number> {
    const released = await prisma.purchase.updateMany({ where: { shipperId, status: "SHIPPING" }, data: { status: "PENDING", shipperId: null, shippingAt: null } });
    return released.count;
  }

  /** Delivered orders per shipper (admin list). */
  static async shipperStats(ids: string[]): Promise<Array<{ shipperId: string; delivered: number }>> {
    if (ids.length === 0) return [];
    const rows = await prisma.purchase.groupBy({ by: ["shipperId"], where: { shipperId: { in: ids }, status: "DELIVERED" }, _count: { _all: true } });
    return rows.flatMap((row) => (row.shipperId ? [{ shipperId: row.shipperId, delivered: row._count._all }] : []));
  }

  /**
   * Shipper: take a PENDING order (→ SHIPPING, assigned to the caller). Repeating it is a no-op for the same shipper.
   * One active delivery per shipper: 409 SHIPPER_BUSY while the caller already has a SHIPPING order (delivered,
   * failed, admin "Gỡ người giao" or a locked account free the slot). The check and the update run in one transaction
   * under a per-shipper advisory lock, so two quick accepts by the same shipper cannot both succeed; two shippers on
   * the same order are decided by the conditional update (status PENDING in the WHERE).
   */
  static async accept(id: string, shipperId: string) {
    const order = await this.orderOf(id);
    if (order.status === "SHIPPING" && order.shipperId === shipperId) return this.shipperView(id, shipperId);
    await prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`shipper:${shipperId}`}))`;
      if ((await transaction.purchase.count({ where: { shipperId, status: "SHIPPING" } })) > 0) throw new AppError(409, "SHIPPER_BUSY", SHIPPER_BUSY_MESSAGE);
      const changed = await transaction.purchase.updateMany({ where: { id, status: "PENDING" }, data: { status: "SHIPPING", shipperId, shippingAt: new Date() } });
      if (changed.count !== 1) throw new AppError(409, "ORDER_NOT_AVAILABLE", "Đơn đã có người nhận.");
    });
    const view = await this.orderOf(id);
    await notifyBuyer(view);
    return this.shipperView(id, shipperId);
  }

  /**
   * Shipper who accepted it: delivered (→ DELIVERED). The lines become normal Kho rows (expiry = delivery day in
   * Vietnam + shelf life; merged by the purchase rules) and are marked bought. Repeating it re-runs the Kho step.
   */
  static async deliver(id: string, shipperId: string) {
    let order = await this.orderOf(id);
    if (order.shipperId !== shipperId) throw new AppError(403, "NOT_YOUR_ORDER", "This order is assigned to another shipper.");
    if (order.status !== "DELIVERED") {
      const changed = await prisma.purchase.updateMany({ where: { id, status: "SHIPPING", shipperId }, data: { status: "DELIVERED", deliveredAt: new Date() } });
      if (changed.count !== 1) throw new AppError(409, "ORDER_NOT_SHIPPING", "Only an order being delivered can be marked delivered.");
      order = await this.orderOf(id);
    }
    const deliveredAt = order.deliveredAt ?? new Date();
    await inventory(`/deliveries/${id}/deliver`, {
      familyId: order.familyId, createdByUserId: order.buyerUserId ?? shipperId,
      lines: order.items.map((line) => ({ ...inventoryLine(line), ...(typeof line.shelfLifeDays === "number" ? { expiryDate: vnDayPlus(deliveredAt, line.shelfLifeDays) } : {}) })),
    });
    // The lines are bought now (Kho has them): same bookkeeping as a purchase (history for suggestions).
    await prisma.$transaction(async (transaction) => {
      for (const line of order.items) {
        await transaction.shoppingItem.updateMany({ where: { id: line.id, inventoryAppliedAt: null }, data: { isPurchased: true, inventoryAppliedAt: deliveredAt } });
        await transaction.purchaseHistory.upsert({
          where: { shoppingItemId: line.id },
          create: { familyId: order.familyId, itemKey: normalizedName(line.name), name: line.name, unit: line.unit, quantity: line.quantity, shoppingItemId: line.id, purchasedAt: deliveredAt },
          update: {},
        });
      }
    });
    await notifyBuyer(order);
    return this.shipperView(id, shipperId);
  }

  /** Shipper who accepted it: could not deliver (→ FAILED, reason); Kho's "Đang giao" rows are removed. */
  static async fail(id: string, shipperId: string, reason: string) {
    const order = await this.orderOf(id);
    if (order.shipperId !== shipperId) throw new AppError(403, "NOT_YOUR_ORDER", "This order is assigned to another shipper.");
    if (order.status !== "FAILED") {
      const changed = await prisma.purchase.updateMany({ where: { id, status: "SHIPPING", shipperId }, data: { status: "FAILED", failedAt: new Date(), failReason: reason } });
      if (changed.count !== 1) throw new AppError(409, "ORDER_NOT_SHIPPING", "Only an order being delivered can be marked failed.");
    }
    await inventory(`/deliveries/${id}/cancel`, { familyId: order.familyId });
    await notifyBuyer(await this.orderOf(id));
    return this.shipperView(id, shipperId);
  }

  /** The order as the shipper sees it after an action (same shape as the shipper list / detail). */
  private static async shipperView(id: string, shipperId: string) {
    const order = await prisma.purchase.findFirst({ where: { id }, include: SHIPPER_ITEMS });
    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    return { ...(await withOwnPhotos([order], [shipperOrderView(order)], shipperId))[0], shipperId: order.shipperId };
  }
}
