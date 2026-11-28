import { prisma } from "../lib/prisma";
import { AppError } from "../lib/app-error";
import { INVENTORY_API_URL, PURCHASE_SYNC_API_KEY } from "./orders.service";

/**
 * Proof-of-delivery photo ("Chụp ảnh giao hàng"), optional.
 * - Who: only the order's own shipper, only while the order is SHIPPING (another shipper's or a waiting order is 404,
 *   a finished one 409). A new photo replaces the old one. "Đã giao" works without a photo.
 * - Storage: the bytes go to inventory-service's internal API (it already has the image pipeline: real type from
 *   magic bytes, max 5 MB, re-encoded JPEG ≤ 1024 px, EXIF / GPS dropped, and an uploads volume); this service keeps
 *   the file name on the order and logs every upload (DeliveryPhotoLog).
 * - Who sees it: admins only (Quản trị › Đơn hàng › "Ảnh giao hàng", streamed through this service). Customer
 *   endpoints never return it (customerOrderView) and the shipper only gets `hasDeliveryPhoto`.
 */
export const DELIVERY_PHOTO_MAX_BODY = 5 * 1024 * 1024 + 64 * 1024;
const inventoryUrl = (path: string) => `${INVENTORY_API_URL.replace(/\/+$/, "")}/api/inventory/internal/delivery-photos${path}`;

/** The rule for an upload (pure): own order and SHIPPING; null = allowed. */
export function deliveryPhotoRefusal(order: { status: string; shipperId: string | null } | null, shipperId: string): AppError | null {
  if (!order || order.shipperId !== shipperId) return new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  if (order.status !== "SHIPPING") return new AppError(409, "ORDER_NOT_SHIPPING", "Chỉ chụp ảnh giao hàng khi đơn đang giao.");
  return null;
}

/**
 * Admin order detail: where the app loads the photo (admin route, AuthImage with the admin's token). `v` changes with
 * every new photo, so a phone's image cache never shows the replaced one.
 */
export const adminDeliveryPhotoView = (order: { id: string; deliveryPhotoFile: string | null; deliveryPhotoAt: Date | null }) =>
  order.deliveryPhotoFile
    ? { url: `/api/shopping-list/admin/orders/${order.id}/delivery-photo?v=${order.deliveryPhotoAt?.getTime() ?? 0}`, takenAt: order.deliveryPhotoAt?.toISOString() ?? null }
    : null;

export class DeliveryPhotoService {
  /** Shipper upload: `body` is the app's multipart body (one image), forwarded as is to inventory-service. */
  static async upload(orderId: string, shipperId: string, body: Buffer, contentType: string, fetcher: typeof fetch = fetch) {
    const order = await prisma.purchase.findFirst({ where: { id: orderId, buyerUserId: { not: null } }, select: { status: true, shipperId: true, deliveryPhotoFile: true } });
    const refusal = deliveryPhotoRefusal(order, shipperId);
    if (refusal) throw refusal;
    let response: Response;
    try {
      response = await fetcher(inventoryUrl(`/${orderId}`), {
        method: "PUT", body: new Uint8Array(body),
        headers: { "content-type": contentType, "x-internal-api-key": PURCHASE_SYNC_API_KEY },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new AppError(503, "PHOTO_STORAGE_UNAVAILABLE", "Không lưu được ảnh lúc này. Thử lại sau.");
    }
    const payload = await response.json().catch(() => ({})) as { data?: { fileName?: unknown }; error?: unknown; message?: unknown };
    if (!response.ok) {
      // The image was refused (type, size, unreadable): same status and code for the app; anything else is ours.
      if (response.status === 400 || response.status === 413) throw new AppError(response.status, typeof payload.error === "string" ? payload.error : "INVALID_UPLOAD", typeof payload.message === "string" ? payload.message : "Ảnh không hợp lệ.");
      throw new AppError(503, "PHOTO_STORAGE_UNAVAILABLE", "Không lưu được ảnh lúc này. Thử lại sau.");
    }
    const fileName = typeof payload.data?.fileName === "string" ? payload.data.fileName : null;
    if (!fileName) throw new AppError(502, "PHOTO_STORAGE_BAD_RESPONSE", "Không lưu được ảnh lúc này. Thử lại sau.");
    const takenAt = new Date();
    // Still the caller's SHIPPING order (it may have changed while the photo was uploading).
    const changed = await prisma.purchase.updateMany({ where: { id: orderId, shipperId, status: "SHIPPING" }, data: { deliveryPhotoFile: fileName, deliveryPhotoAt: takenAt } });
    if (changed.count !== 1) throw new AppError(409, "ORDER_NOT_SHIPPING", "Chỉ chụp ảnh giao hàng khi đơn đang giao.");
    await prisma.deliveryPhotoLog.create({ data: { shipperId, orderId, action: order?.deliveryPhotoFile ? "REPLACE" : "UPLOAD" } });
    return { hasDeliveryPhoto: true, deliveryPhotoAt: takenAt.toISOString() };
  }

  /** Admin: the order's photo bytes (JPEG); 404 when there is none. */
  static async adminPhoto(orderId: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
    const order = await prisma.purchase.findFirst({ where: { id: orderId }, select: { deliveryPhotoFile: true } });
    if (!order?.deliveryPhotoFile) throw new AppError(404, "PHOTO_NOT_FOUND", "Đơn này chưa có ảnh giao hàng.");
    let response: Response;
    try {
      response = await fetcher(inventoryUrl(`/${orderId}/${order.deliveryPhotoFile}`), { headers: { "x-internal-api-key": PURCHASE_SYNC_API_KEY }, signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new AppError(503, "PHOTO_STORAGE_UNAVAILABLE", "Không tải được ảnh lúc này.");
    }
    if (response.status === 404) throw new AppError(404, "PHOTO_NOT_FOUND", "Không tìm thấy ảnh giao hàng.");
    if (!response.ok) throw new AppError(503, "PHOTO_STORAGE_UNAVAILABLE", "Không tải được ảnh lúc này.");
    return Buffer.from(await response.arrayBuffer());
  }
}
