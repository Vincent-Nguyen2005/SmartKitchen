import express, { Router } from "express";
import { ShoppingListController } from "../controllers/shopping-list.controller";
import { requireActiveShipper, requireAdmin, requireShipper } from "../middleware/auth.middleware";
import { DELIVERY_PHOTO_MAX_BODY } from "../services/delivery-photo.service";

/** The proof-of-delivery photo body (multipart, one image ≤ 5 MB plus the part headers); forwarded as is. */
const photoBody = (req: express.Request, res: express.Response, next: express.NextFunction) =>
  express.raw({ type: "multipart/form-data", limit: DELIVERY_PHOTO_MAX_BODY })(req, res, (error?: unknown) => {
    if (!error) return next();
    const status = (error as { status?: number }).status === 413 ? 413 : 400;
    res.status(status).json({ success: false, code: status === 413 ? "PHOTO_TOO_LARGE" : "INVALID_UPLOAD", message: status === 413 ? "Ảnh phải nhỏ hơn 5 MB." : "Không đọc được ảnh." });
  });

const router = Router();

// Quản trị › Đơn hàng and Doanh thu (ADMIN only; order actions are in OrderAuditLog).
router.get("/admin/orders", requireAdmin, ShoppingListController.adminOrders);
router.get("/admin/orders/:id", requireAdmin, ShoppingListController.adminOrder);
router.get("/admin/orders/:id/delivery-photo", requireAdmin, ShoppingListController.adminDeliveryPhoto);
router.post("/admin/orders/:id/cancel", requireAdmin, ShoppingListController.adminCancelOrder);
router.post("/admin/orders/:id/unassign", requireAdmin, ShoppingListController.adminUnassignOrder);
router.get("/admin/revenue", requireAdmin, ShoppingListController.adminRevenue);
// Quản trị › Chương trình khuyến mãi (ADMIN only; every change is in PromotionAuditLog).
router.get("/admin/promotions", requireAdmin, ShoppingListController.adminPromotions);
router.post("/admin/promotions", requireAdmin, ShoppingListController.createPromotion);
router.put("/admin/promotions/:id", requireAdmin, ShoppingListController.updatePromotion);
router.patch("/admin/promotions/:id/active", requireAdmin, ShoppingListController.setPromotionActive);
// Running checkout promotions for Đi chợ (product tags, order banner); any signed-in user.
router.get("/promotions/active", ShoppingListController.activePromotions);
router.post("/generate", ShoppingListController.generate);
router.get("/", ShoppingListController.list);
router.get("/suggestions", ShoppingListController.suggestions);
router.get("/spending", ShoppingListController.spending);
// Delivery orders (customer): list, last delivery details, cancel while PENDING.
router.get("/orders", ShoppingListController.orders);
router.get("/orders/last-delivery", ShoppingListController.lastDelivery);
router.post("/orders/hide", ShoppingListController.hideOrders);
router.post("/orders/:id/cancel", ShoppingListController.cancelOrder);
// Shipper API: SHIPPER role in the token and an account that is still active (auth-service).
const shipper = [requireShipper, requireActiveShipper];
router.get("/shipper/orders", ...shipper, ShoppingListController.shipperOrders);
router.get("/shipper/orders/:id", ...shipper, ShoppingListController.shipperOrder);
router.post("/shipper/orders/:id/accept", ...shipper, ShoppingListController.acceptOrder);
router.post("/shipper/orders/:id/deliver", ...shipper, ShoppingListController.deliverOrder);
router.post("/shipper/orders/:id/fail", ...shipper, ShoppingListController.failOrder);
// Proof-of-delivery photo (own SHIPPING / DELIVERED orders; seen by admins and the shipper who took it), map pins, cash collected, Hồ sơ numbers.
router.post("/shipper/orders/:id/delivery-photo", ...shipper, photoBody, ShoppingListController.uploadDeliveryPhoto);
router.get("/shipper/orders/:id/delivery-photo", ...shipper, ShoppingListController.shipperDeliveryPhoto);
router.get("/shipper/map", ...shipper, ShoppingListController.shipperMap);
router.get("/shipper/cash", ...shipper, ShoppingListController.shipperCash);
router.get("/shipper/profile", ...shipper, ShoppingListController.shipperProfile);
router.post("/items", ShoppingListController.addItem);
router.post("/items/ensure", ShoppingListController.ensureItems);
router.post("/checkout", ShoppingListController.checkout);
router.post("/checkout/preview", ShoppingListController.checkoutPreview);
router.post("/items/:id/purchase", ShoppingListController.confirmPurchase);
router.patch("/items/:id", ShoppingListController.updateItem);
router.delete("/items/:id", ShoppingListController.deleteItem);
router.patch("/:id/complete", ShoppingListController.complete);

export default router;
