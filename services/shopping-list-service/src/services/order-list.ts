const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
/** The Vietnam calendar day `days` after `date` (YYYY-MM-DD). */
const vnDayPlus = (date: Date, days: number): string => {
  const shifted = new Date(date.getTime() + VN_OFFSET_MS);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
};

/**
 * The customer's "Đơn hàng" list (Đi chợ): which orders it shows and in what order. Pure; covered by
 * order-list.test.ts. Only this list is affected: orders are never deleted, and Chi tiêu, admin Doanh thu, the
 * shipper's Tiền thu and admin Đơn hàng read the orders directly (no hide, no 7-day rule).
 *
 * - Order: PENDING ("Đã đặt") first, then SHIPPING ("Đang giao"), then finished (DELIVERED / CANCELLED / FAILED);
 *   newest first within each group (by order time).
 * - A finished order leaves the list ORDER_LIST_VISIBLE_DAYS (7) Vietnam days after its final status: finished on
 *   1/12, it is listed through 8/12 and gone on 9/12 (Asia/Ho_Chi_Minh calendar days, not 168 hours).
 * - Each family member can also hide finished orders from their own list ("Ẩn"; OrderHide, per user).
 */
export const ORDER_LIST_VISIBLE_DAYS = 7;
export const FINISHED_STATUSES = ["DELIVERED", "CANCELLED", "FAILED"] as const;
export const ACTIVE_STATUSES = ["PENDING", "SHIPPING"] as const;

export type ListedOrder = {
  id: string;
  status: string;
  purchasedAt: Date | string;
  deliveredAt?: Date | string | null;
  cancelledAt?: Date | string | null;
  failedAt?: Date | string | null;
  updatedAt?: Date | string | null;
};

export const isFinished = (status: string): boolean => (FINISHED_STATUSES as readonly string[]).includes(status);

/** When the order reached its final status (older rows without the timestamp: their last update). */
export const finalStatusAt = (order: ListedOrder): Date | null => {
  const value = order.status === "DELIVERED" ? order.deliveredAt : order.status === "CANCELLED" ? order.cancelledAt : order.status === "FAILED" ? order.failedAt : null;
  const at = value ?? (isFinished(order.status) ? order.updatedAt : null);
  return at ? new Date(at) : null;
};

/** The first instant still listed: 00:00 in Vietnam, ORDER_LIST_VISIBLE_DAYS days before today. */
export const listCutoff = (now: Date = new Date()): Date => new Date(`${vnDayPlus(now, -ORDER_LIST_VISIBLE_DAYS)}T00:00:00+07:00`);

/** Still in the list: active, or finished on or after the cutoff day. */
export const isListed = (order: ListedOrder, now: Date = new Date()): boolean => {
  if (!isFinished(order.status)) return true;
  const at = finalStatusAt(order);
  return at !== null && at.getTime() >= listCutoff(now).getTime();
};

const group = (status: string): number => (status === "PENDING" ? 0 : status === "SHIPPING" ? 1 : 2);

/** PENDING, SHIPPING, finished; newest order first within each group. */
export const sortOrderList = <T extends ListedOrder>(orders: readonly T[]): T[] =>
  [...orders].sort((left, right) => group(left.status) - group(right.status) || new Date(right.purchasedAt).getTime() - new Date(left.purchasedAt).getTime());

/**
 * The Prisma filter for the listed orders of a family: active ones, plus finished ones whose final status is on or
 * after the cutoff (rows without a final timestamp by their last update).
 */
export const listedWhere = (familyId: string, now: Date = new Date()) => {
  const cutoff = listCutoff(now);
  return {
    familyId,
    buyerUserId: { not: null },
    OR: [
      { status: { in: [...ACTIVE_STATUSES] } },
      { status: "DELIVERED" as const, deliveredAt: { gte: cutoff } },
      { status: "CANCELLED" as const, cancelledAt: { gte: cutoff } },
      { status: "FAILED" as const, failedAt: { gte: cutoff } },
      { status: { in: [...FINISHED_STATUSES] }, deliveredAt: null, cancelledAt: null, failedAt: null, updatedAt: { gte: cutoff } },
    ],
  };
};
