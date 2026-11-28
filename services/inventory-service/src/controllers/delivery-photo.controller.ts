import { existsSync } from "node:fs";
import { NextFunction, Request, Response } from "express";
import { readSingleImage } from "./photo.controller";
import { DeliveryPhotoStorage, deliveryPhotoPath, isDeliveryPhotoFileName, isOrderId } from "../services/delivery-photo-storage.service";

const notFound = () => Object.assign(new Error("Photo not found"), { statusCode: 404, code: "PHOTO_NOT_FOUND" });

/**
 * Internal API for shopping-list-service (x-internal-api-key): proof-of-delivery photos. shopping-list-service checks
 * the shipper / admin rules before calling; this side only validates the image and the ids.
 */
export class DeliveryPhotoController {
  /** PUT /internal/delivery-photos/:orderId: one JPEG / PNG / WebP image (max 5 MB); replaces the order's photo. */
  static async save(req: Request, res: Response, next: NextFunction) {
    try {
      const orderId = String(req.params.orderId ?? "");
      if (!isOrderId(orderId)) throw notFound();
      const file = await readSingleImage(req, res);
      const fileName = await DeliveryPhotoStorage.save(orderId, file.data);
      res.status(201).json({ success: true, data: { fileName } });
    } catch (err) {
      next(err);
    }
  }

  /** GET /internal/delivery-photos/:orderId/:file: the stored JPEG. */
  static async serve(req: Request, res: Response, next: NextFunction) {
    try {
      const orderId = String(req.params.orderId ?? "");
      const fileName = String(req.params.file ?? "");
      if (!isOrderId(orderId) || !isDeliveryPhotoFileName(fileName)) throw notFound();
      const filePath = deliveryPhotoPath(orderId, fileName);
      if (!existsSync(filePath)) throw notFound();
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.type("image/jpeg");
      res.sendFile(filePath, { dotfiles: "deny" }, (error) => {
        if (error && !res.headersSent) next(notFound());
      });
    } catch (err) {
      next(err);
    }
  }
}
