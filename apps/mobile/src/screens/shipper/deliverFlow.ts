/**
 * Shipper "Đã giao" with the proof-of-delivery camera (pure orchestration, no React Native; covered by
 * deliverFlow.test.ts). ShipperOrderDetail injects the camera (pickDeliveryPhoto, same resize as the photo sheet;
 * web: the file picker), the upload, the in-app confirm dialog and the delivery call.
 *
 * - The order already has a photo: no camera, the confirm shows that photo.
 * - No photo: the camera opens at once. A taken photo is uploaded first; the confirm then shows it. "Chưa" keeps the
 *   order SHIPPING and the photo stays saved.
 * - Camera cancelled: straight to the normal confirm without a photo (no extra question).
 * - Camera permission denied, camera error or upload failure: a short message, then the normal confirm without a
 *   photo. Delivery is never confirmed with a half-uploaded photo, and nothing is lost: the photo can be added later
 *   with the camera button in "Ảnh giao hàng".
 */
import { deliveryPhotoErrorText } from "./shipper";

export type DeliveryPhoto = { url: string; takenAt: string | null };
/** The camera's answer (same shape as inventoryPhoto's PhotoPickResult). */
export type CaptureResult<Photo> =
  | { status: "picked"; photo: Photo }
  | { status: "cancelled" }
  | { status: "denied" }
  | { status: "error"; message: string };

export const DELIVER_CAMERA_DENIED_TEXT = "Chưa có quyền camera nên chưa chụp ảnh giao hàng. Bạn vẫn có thể xác nhận đã giao.";
export const DELIVER_UPLOAD_FAILED_PREFIX = "Chưa lưu được ảnh giao hàng";

export type DeliverFlowDeps<Photo> = {
  /** The order's current photo, if it has one. */
  existingPhoto: DeliveryPhoto | null;
  /** The order has a photo (even when its URL is not loaded): never opens the camera again. */
  hasPhoto: boolean;
  capture: () => Promise<CaptureResult<Photo>>;
  /** Stores the photo with the order; returns the saved photo (or throws). */
  upload: (photo: Photo) => Promise<DeliveryPhoto | null>;
  /** A short message on the screen (permission, camera or upload problem). */
  notify: (text: string) => void;
  /** The order now has this photo (the detail shows it in "Ảnh giao hàng"). */
  onPhotoSaved: (photo: DeliveryPhoto | null) => void;
  /** "Xác nhận đã giao và thu …?" with the photo's thumbnail when there is one; true = "Đã giao". */
  confirm: (photo: DeliveryPhoto | null) => Promise<boolean>;
  /** Marks the order delivered. */
  deliver: () => Promise<void>;
};

export type DeliverOutcome = "delivered" | "kept";

export async function runDeliverFlow<Photo>(deps: DeliverFlowDeps<Photo>): Promise<DeliverOutcome> {
  let shown: DeliveryPhoto | null = deps.existingPhoto;
  if (!shown && !deps.hasPhoto) {
    const result = await deps.capture();
    if (result.status === "denied") deps.notify(DELIVER_CAMERA_DENIED_TEXT);
    else if (result.status === "error") deps.notify(result.message);
    else if (result.status === "picked") {
      try {
        shown = await deps.upload(result.photo);
        deps.onPhotoSaved(shown);
      } catch (error) {
        shown = null;
        deps.notify(`${DELIVER_UPLOAD_FAILED_PREFIX}: ${deliveryPhotoErrorText(error)} Bạn có thể thêm ảnh sau trong "Ảnh giao hàng".`);
      }
    }
  }
  if (!(await deps.confirm(shown))) return "kept";
  await deps.deliver();
  return "delivered";
}
