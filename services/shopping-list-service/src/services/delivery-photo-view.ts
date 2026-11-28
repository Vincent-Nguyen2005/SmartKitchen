import { prisma } from "../lib/prisma";
import { AppError } from "../lib/app-error";

/**
 * Proof-of-delivery photo rules and views (no dependency on orders.service, which uses them).
 * - Who may upload / replace: the order's own shipper while it is SHIPPING, and at any time after it is DELIVERED
 *   (no time limit, also from Lịch sử). CANCELLED / FAILED / PENDING orders: 409. Another shipper's order: 404.
 * - Who may see it: admins, and the owning shipper, and only a photo they took themselves (the latest
 *   DeliveryPhotoLog row says who): a shipper who takes over an unassigned order never sees the previous one's photo.
 *   Customers never receive it.
 * - Every upload is a DeliveryPhotoLog row (UPLOAD, then REPLACE); "Đã thay ảnh N lần" = rows − 1.
 */
export const PHOTO_CHANGE_STATUSES = ["SHIPPING", "DELIVERED"] as const;

/** The rule for an upload (pure): own order, SHIPPING or DELIVERED; null = allowed. */
export function deliveryPhotoRefusal(order: { status: string; shipperId: string | null } | null, shipperId: string): AppError | null {
  if (!order || order.shipperId !== shipperId) return new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  if (!(PHOTO_CHANGE_STATUSES as readonly string[]).includes(order.status)) return new AppError(409, "PHOTO_NOT_ALLOWED", "Chỉ chụp ảnh cho đơn đang giao hoặc đã giao.");
  return null;
}

/** Whether `shipperId` may see this order's photo (pure): own order, a photo exists, and they took it. */
export const shipperMaySeePhoto = (order: { status: string; shipperId: string | null; deliveryPhotoFile: string | null }, photoBy: string | null, shipperId: string): boolean =>
  order.deliveryPhotoFile !== null && order.shipperId === shipperId && photoBy === shipperId && (PHOTO_CHANGE_STATUSES as readonly string[]).includes(order.status);

/** `v` changes with every new photo, so a phone's image cache never shows the replaced one. */
const version = (takenAt: Date | null) => takenAt?.getTime() ?? 0;

/** Admin order detail: the latest photo (admin route, AuthImage with the admin's token) and how often it was replaced. */
export const adminDeliveryPhotoView = (order: { id: string; deliveryPhotoFile: string | null; deliveryPhotoAt: Date | null }, uploads = 1) =>
  order.deliveryPhotoFile
    ? { url: `/api/shopping-list/admin/orders/${order.id}/delivery-photo?v=${version(order.deliveryPhotoAt)}`, takenAt: order.deliveryPhotoAt?.toISOString() ?? null, replacements: Math.max(0, uploads - 1) }
    : null;

/** The owning shipper's view of their photo (shipper route). */
export const shipperDeliveryPhotoView = (order: { id: string; deliveryPhotoAt: Date | null }) =>
  ({ url: `/api/shopping-list/shipper/orders/${order.id}/delivery-photo?v=${version(order.deliveryPhotoAt)}`, takenAt: order.deliveryPhotoAt?.toISOString() ?? null });

/** Who took the current photo of each order (the latest DeliveryPhotoLog row). */
export async function photoTakers(orderIds: string[]): Promise<Map<string, string>> {
  if (orderIds.length === 0) return new Map();
  const rows = await prisma.deliveryPhotoLog.findMany({ where: { orderId: { in: orderIds } }, orderBy: { createdAt: "desc" }, select: { orderId: true, shipperId: true } });
  const takers = new Map<string, string>();
  for (const row of rows) if (!takers.has(row.orderId)) takers.set(row.orderId, row.shipperId);
  return takers;
}
