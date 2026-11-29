-- Per-user "Ẩn" for finished orders in the customer's Đơn hàng list. Additive; orders are never changed.
CREATE TABLE "OrderHide" (
    "purchaseId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "hiddenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderHide_pkey" PRIMARY KEY ("purchaseId","userId")
);

CREATE INDEX "OrderHide_userId_idx" ON "OrderHide"("userId");
