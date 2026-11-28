-- Proof-of-delivery photos (shipper "Chụp ảnh giao hàng", admin-only). Additive.

-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN "deliveryPhotoFile" TEXT,
ADD COLUMN "deliveryPhotoAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "DeliveryPhotoLog" (
    "id" UUID NOT NULL,
    "shipperId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryPhotoLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeliveryPhotoLog_orderId_createdAt_idx" ON "DeliveryPhotoLog"("orderId", "createdAt");
