import { randomBytes } from "node:crypto";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { MAX_PHOTO_EDGE, photoUploadDir, processImage } from "./photo-storage.service";

/**
 * Proof-of-delivery photos ("Chụp ảnh giao hàng"), stored for shopping-list-service, which owns the orders and decides
 * who may upload (the shipper of a SHIPPING order) and who may see them (admins only). This service only stores
 * bytes: re-encoded by the same image pipeline as Kho photos (real type from magic bytes, JPEG, at most 1024 px,
 * EXIF / GPS dropped), one folder per order on the existing uploads volume: <uploads>/delivery-photos/<orderId>/<random>.jpg.
 * Reached only through the internal API (x-internal-api-key), never by the app directly.
 */
const FILE_NAME = /^[a-f0-9]{32}\.jpg$/;
const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Next to the item photos and avatars on the same volume. */
export const deliveryPhotoDir = (): string => path.resolve(path.join(path.dirname(photoUploadDir()), "delivery-photos"));
export const isDeliveryPhotoFileName = (value: string): boolean => FILE_NAME.test(value);
export const isOrderId = (value: string): boolean => ORDER_ID.test(value);

const orderDir = (orderId: string): string => {
  if (!isOrderId(orderId)) throw new Error("Invalid order id");
  return path.join(deliveryPhotoDir(), orderId.toLowerCase());
};
export const deliveryPhotoPath = (orderId: string, fileName: string): string => {
  if (!isDeliveryPhotoFileName(fileName)) throw new Error("Invalid photo file name");
  return path.join(orderDir(orderId), fileName);
};

const removeOthers = async (orderId: string, keep: string): Promise<void> => {
  const names = await readdir(orderDir(orderId)).catch(() => [] as string[]);
  await Promise.all(names.filter((name) => isDeliveryPhotoFileName(name) && name !== keep).map((name) =>
    unlink(path.join(orderDir(orderId), name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") console.error("[delivery-photo] could not delete file", error.code);
    })));
};

export const DeliveryPhotoStorage = {
  /** Stores the order's photo (a new one replaces the old file); returns the file name. */
  async save(orderId: string, input: Buffer): Promise<string> {
    let output: Buffer;
    try {
      output = await processImage(input, MAX_PHOTO_EDGE);
    } catch {
      throw Object.assign(new Error("The image could not be read."), { statusCode: 400, code: "PHOTO_UNREADABLE" });
    }
    const fileName = `${randomBytes(16).toString("hex")}.jpg`;
    await mkdir(orderDir(orderId), { recursive: true });
    await writeFile(deliveryPhotoPath(orderId, fileName), output, { flag: "wx", mode: 0o640 });
    await removeOthers(orderId, fileName);
    return fileName;
  },
};
