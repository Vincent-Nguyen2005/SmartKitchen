import { prisma } from "../lib/prisma";
import { AppError } from "../lib/app-error";
import { INVENTORY_API_URL, PURCHASE_SYNC_API_KEY } from "./orders.service";
import { deliveryPhotoRefusal, photoTakers, PHOTO_CHANGE_STATUSES, shipperDeliveryPhotoView, shipperMaySeePhoto } from "./delivery-photo-view";

export { adminDeliveryPhotoView, deliveryPhotoRefusal } from "./delivery-photo-view";

/**
 * Proof-of-delivery photo ("Chụp ảnh giao hàng"), optional. Rules in delivery-photo-view.ts:
 * - Upload / replace: the order's own shipper while SHIPPING and at any time after DELIVERED (no time limit).
 * - Storage: the bytes go to inventory-service's internal API (image pipeline: real type from magic bytes, max 5 MB,
 *   re-encoded JPEG ≤ 1024 px, EXIF / GPS dropped; a new photo deletes the order's old file). This service keeps the
 *   file name on the order and logs every upload (DeliveryPhotoLog).
 * - View: admins (Quản trị › Đơn hàng › "Ảnh giao hàng") and the owning shipper (their own photo). Customer endpoints
 *   never return it (customerOrderView).
 */
export const DELIVERY_PHOTO_MAX_BODY = 5 * 1024 * 1024 + 64 * 1024;
const inventoryUrl = (path: string) => `${INVENTORY_API_URL.replace(/\/+$/, "")}/api/inventory/internal/delivery-photos${path}`;

const fetchStored = async (orderId: string, fileName: string, fetcher: typeof fetch): Promise<Buffer> => {
  let response: Response;
  try {
    response = await fetcher(inventoryUrl(`/${orderId}/${fileName}`), { headers: { "x-internal-api-key": PURCHASE_SYNC_API_KEY }, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new AppError(503, "PHOTO_STORAGE_UNAVAILABLE", "Không tải được ảnh lúc này.");
  }
  if (response.status === 404) throw new AppError(404, "PHOTO_NOT_FOUND", "Không tìm thấy ảnh giao hàng.");
  if (!response.ok) throw new AppError(503, "PHOTO_STORAGE_UNAVAILABLE", "Không tải được ảnh lúc này.");
  return Buffer.from(await response.arrayBuffer());
};

export class DeliveryPhotoService {
  /** Shipper upload: `body` is the app's multipart body (one image), forwarded as is to inventory-service. */
  static async upload(orderId: string, shipperId: string, body: Buffer, contentType: string, fetcher: typeof fetch = fetch) {
    const order = await prisma.purchase.findFirst({ where: { id: orderId, buyerUserId: { not: null } }, select: { id: true, status: true, shipperId: true, deliveryPhotoFile: true } });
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
    // Still the caller's order, still being delivered or delivered (it may have changed while the photo was uploading).
    const changed = await prisma.purchase.updateMany({
      where: { id: orderId, shipperId, status: { in: [...PHOTO_CHANGE_STATUSES] } },
      data: { deliveryPhotoFile: fileName, deliveryPhotoAt: takenAt },
    });
    if (changed.count !== 1) throw new AppError(409, "PHOTO_NOT_ALLOWED", "Chỉ chụp ảnh cho đơn đang giao hoặc đã giao.");
    await prisma.deliveryPhotoLog.create({ data: { shipperId, orderId, action: order?.deliveryPhotoFile ? "REPLACE" : "UPLOAD" } });
    return { hasDeliveryPhoto: true, deliveryPhotoAt: takenAt.toISOString(), deliveryPhoto: shipperDeliveryPhotoView({ id: orderId, deliveryPhotoAt: takenAt }) };
  }

  /** Admin: the order's photo bytes (JPEG); 404 when there is none. */
  static async adminPhoto(orderId: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
    const order = await prisma.purchase.findFirst({ where: { id: orderId }, select: { deliveryPhotoFile: true } });
    if (!order?.deliveryPhotoFile) throw new AppError(404, "PHOTO_NOT_FOUND", "Đơn này chưa có ảnh giao hàng.");
    return fetchStored(orderId, order.deliveryPhotoFile, fetcher);
  }

  /** Owning shipper: the photo they took for their own order; 404 for anything else (no hint that one exists). */
  static async shipperPhoto(orderId: string, shipperId: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
    const order = await prisma.purchase.findFirst({ where: { id: orderId, buyerUserId: { not: null } }, select: { status: true, shipperId: true, deliveryPhotoFile: true } });
    const takenBy = order ? (await photoTakers([orderId])).get(orderId) ?? null : null;
    if (!order || !shipperMaySeePhoto(order, takenBy, shipperId)) throw new AppError(404, "PHOTO_NOT_FOUND", "Không tìm thấy ảnh giao hàng.");
    return fetchStored(orderId, order.deliveryPhotoFile as string, fetcher);
  }
}
