-- Payment batches, order collections and charges, and store-scoped accounting.
--
-- This migration introduces the authoritative financial records
-- (OrderCollectable / OrderCollection / OrderCharge), the PaymentBatch sources
-- of an accounting batch, and store scope on AccountingBatch and Expense.
--
-- Backfill strategy (explicit, best effort, never invented per-order splits):
--   * OrderCollectable  <- Order.customerCollectable (exact, one row per order).
--   * OrderCollection   <- Order.amountPaid as one MANUAL collection when > 0
--                          (the historical advance / counter collection).
--                        <- each active OrderPaymentAssociation.courierCollectedAmount
--                          as a COURIER collection (the courier's own reported value).
--                        <- the remaining Order.collectedAmount, if any, as one MANUAL
--                          collection flagged {"legacy":true,"kind":"residual"}.
--   * OrderCharge       <- each active association's allocated delivery / COD / other /
--                          return values, as COURIER charges.
--   * ExchangeLink      <- no cost backfill is possible for exchanges created before
--                          this release: those links stay unresolved (NULL) and are
--                          reported as unresolved rather than costed at zero.
--   * AccountingBatch / Expense storeId
--                        <- the store of the batch's own expense or matched order,
--                          falls back to the user's store and finally to the oldest
--                          store. Accounting batches that were already ACCOUNTED keep
--                          their recorded totals, and their old courier/in-store payment
--                          sources are no longer accounting sources, so an OPEN batch
--                          that only had those sources must be rebuilt as a payment
--                          batch before it can be closed.

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
CREATE TYPE "CollectionSource" AS ENUM ('MANUAL', 'COURIER', 'ONLINE');
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER');
CREATE TYPE "ChargeType" AS ENUM ('COURIER_DELIVERY', 'COURIER_COD', 'COURIER_OTHER', 'COURIER_RETURN', 'MANUAL', 'SYSTEM');
CREATE TYPE "ChargeSource" AS ENUM ('COURIER', 'MANUAL', 'SYSTEM');

-- ---------------------------------------------------------------------------
-- OrderCollectable
-- ---------------------------------------------------------------------------
CREATE TABLE "OrderCollectable" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "computedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "OrderCollectable_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderCollectable_orderId_key" ON "OrderCollectable"("orderId");
ALTER TABLE "OrderCollectable" ADD CONSTRAINT "OrderCollectable_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "OrderCollectable" ("id", "orderId", "amount", "computedAt", "createdAt", "updatedAt")
SELECT 'oc' || substr(md5(o."id"), 1, 24), o."id", o."customerCollectable", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Order" o;

-- ---------------------------------------------------------------------------
-- OrderCollection
-- ---------------------------------------------------------------------------
CREATE TABLE "OrderCollection" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "source" "CollectionSource" NOT NULL,
    "paymentMethod" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "sourceKey" VARCHAR(120),
    "externalRef" VARCHAR(120),
    "collectedAt" TIMESTAMPTZ(3) NOT NULL,
    "metadata" JSONB,
    "recordedById" TEXT,
    "recordedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "OrderCollection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderCollection_orderId_source_sourceKey_key" ON "OrderCollection"("orderId", "source", "sourceKey");
CREATE INDEX "OrderCollection_orderId_idx" ON "OrderCollection"("orderId");
CREATE INDEX "OrderCollection_collectedAt_idx" ON "OrderCollection"("collectedAt");
ALTER TABLE "OrderCollection" ADD CONSTRAINT "OrderCollection_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Historical advance / counter collection.
INSERT INTO "OrderCollection" ("id", "orderId", "amount", "source", "paymentMethod", "sourceKey", "collectedAt", "metadata", "createdAt", "updatedAt")
SELECT 'ocl' || substr(md5(o."id" || ':advance'), 1, 24), o."id", o."amountPaid", 'MANUAL', 'CASH', NULL, o."orderDate",
       jsonb_build_object('legacy', true, 'kind', 'advance', 'migratedFrom', 'Order.amountPaid'),
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Order" o
WHERE o."amountPaid" IS NOT NULL AND o."amountPaid" > 0;

-- Couriers' own reported per-consignment collections.
INSERT INTO "OrderCollection" ("id", "orderId", "amount", "source", "paymentMethod", "sourceKey", "collectedAt", "metadata", "createdAt", "updatedAt")
SELECT 'ocl' || substr(md5(a."id" || ':courier'), 1, 24), a."orderId", a."courierCollectedAmount", 'COURIER', 'CASH',
       substr('courier:legacy:' || cp."paymentId" || ':' || a."id", 1, 120),
       COALESCE(cp."paidAt", cp."createdAt"),
       jsonb_build_object('legacy', true, 'kind', 'courier', 'provider', cp."provider", 'paymentId', cp."paymentId"),
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "OrderPaymentAssociation" a
JOIN "CourierPayment" cp ON cp."id" = a."courierPaymentId"
WHERE a."isActive" = true AND a."isIncluded" = true AND a."courierCollectedAmount" IS NOT NULL AND a."courierCollectedAmount" > 0;

-- Residual collected money that no record explains: one flagged manual collection.
INSERT INTO "OrderCollection" ("id", "orderId", "amount", "source", "paymentMethod", "sourceKey", "collectedAt", "metadata", "createdAt", "updatedAt")
SELECT 'ocl' || substr(md5(o."id" || ':residual'), 1, 24), o."id",
       ROUND(o."collectedAmount" - COALESCE(migrated."total", 0), 2), 'MANUAL', 'CASH', NULL, o."orderDate",
       jsonb_build_object('legacy', true, 'kind', 'residual', 'migratedFrom', 'Order.collectedAmount'),
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Order" o
JOIN LATERAL (
  SELECT COALESCE(SUM(c."amount"), 0) AS "total" FROM "OrderCollection" c WHERE c."orderId" = o."id"
) migrated ON true
WHERE o."collectedAmount" IS NOT NULL
  AND ROUND(o."collectedAmount" - COALESCE(migrated."total", 0), 2) > 0;

-- ---------------------------------------------------------------------------
-- OrderCharge
-- ---------------------------------------------------------------------------
CREATE TABLE "OrderCharge" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "chargeType" "ChargeType" NOT NULL,
    "source" "ChargeSource" NOT NULL,
    "sourceKey" VARCHAR(120),
    "externalRef" VARCHAR(120),
    "chargedAt" TIMESTAMPTZ(3) NOT NULL,
    "metadata" JSONB,
    "recordedById" TEXT,
    "recordedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "OrderCharge_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderCharge_orderId_chargeType_sourceKey_key" ON "OrderCharge"("orderId", "chargeType", "sourceKey");
CREATE INDEX "OrderCharge_orderId_idx" ON "OrderCharge"("orderId");
CREATE INDEX "OrderCharge_chargedAt_idx" ON "OrderCharge"("chargedAt");
ALTER TABLE "OrderCharge" ADD CONSTRAINT "OrderCharge_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "OrderCharge" ("id", "orderId", "amount", "chargeType", "source", "sourceKey", "chargedAt", "metadata", "createdAt", "updatedAt")
SELECT 'och' || substr(md5(a."id" || ':delivery'), 1, 24), a."orderId", a."allocatedDelivery", 'COURIER_DELIVERY', 'COURIER',
       substr('courier:legacy:' || cp."paymentId" || ':' || a."id" || ':COURIER_DELIVERY', 1, 120),
       COALESCE(cp."paidAt", cp."createdAt"),
       jsonb_build_object('legacy', true, 'provider', cp."provider", 'paymentId', cp."paymentId"),
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "OrderPaymentAssociation" a
JOIN "CourierPayment" cp ON cp."id" = a."courierPaymentId"
WHERE a."isActive" = true AND a."isIncluded" = true AND a."allocatedDelivery" IS NOT NULL AND a."allocatedDelivery" > 0;

INSERT INTO "OrderCharge" ("id", "orderId", "amount", "chargeType", "source", "sourceKey", "chargedAt", "metadata", "createdAt", "updatedAt")
SELECT 'och' || substr(md5(a."id" || ':cod'), 1, 24), a."orderId", a."allocatedCod", 'COURIER_COD', 'COURIER',
       substr('courier:legacy:' || cp."paymentId" || ':' || a."id" || ':COURIER_COD', 1, 120),
       COALESCE(cp."paidAt", cp."createdAt"),
       jsonb_build_object('legacy', true, 'provider', cp."provider", 'paymentId', cp."paymentId"),
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "OrderPaymentAssociation" a
JOIN "CourierPayment" cp ON cp."id" = a."courierPaymentId"
WHERE a."isActive" = true AND a."isIncluded" = true AND a."allocatedCod" IS NOT NULL AND a."allocatedCod" > 0;

INSERT INTO "OrderCharge" ("id", "orderId", "amount", "chargeType", "source", "sourceKey", "chargedAt", "metadata", "createdAt", "updatedAt")
SELECT 'och' || substr(md5(a."id" || ':other'), 1, 24), a."orderId", a."allocatedOther", 'COURIER_OTHER', 'COURIER',
       substr('courier:legacy:' || cp."paymentId" || ':' || a."id" || ':COURIER_OTHER', 1, 120),
       COALESCE(cp."paidAt", cp."createdAt"),
       jsonb_build_object('legacy', true, 'provider', cp."provider", 'paymentId', cp."paymentId"),
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "OrderPaymentAssociation" a
JOIN "CourierPayment" cp ON cp."id" = a."courierPaymentId"
WHERE a."isActive" = true AND a."isIncluded" = true AND a."allocatedOther" IS NOT NULL AND a."allocatedOther" > 0;

INSERT INTO "OrderCharge" ("id", "orderId", "amount", "chargeType", "source", "sourceKey", "chargedAt", "metadata", "createdAt", "updatedAt")
SELECT 'och' || substr(md5(a."id" || ':return'), 1, 24), a."orderId", a."allocatedReturn", 'COURIER_RETURN', 'COURIER',
       substr('courier:legacy:' || cp."paymentId" || ':' || a."id" || ':COURIER_RETURN', 1, 120),
       COALESCE(cp."paidAt", cp."createdAt"),
       jsonb_build_object('legacy', true, 'provider', cp."provider", 'paymentId', cp."paymentId"),
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "OrderPaymentAssociation" a
JOIN "CourierPayment" cp ON cp."id" = a."courierPaymentId"
WHERE a."isActive" = true AND a."isIncluded" = true AND a."allocatedReturn" IS NOT NULL AND a."allocatedReturn" > 0;

-- ---------------------------------------------------------------------------
-- ExchangeLink cost snapshot
-- ---------------------------------------------------------------------------
ALTER TABLE "ExchangeLink" ADD COLUMN "originalUnitCostSnapshot" DECIMAL(14,2);
ALTER TABLE "ExchangeLink" ADD COLUMN "originalCostSnapshot" DECIMAL(14,2);
ALTER TABLE "ExchangeLink" ADD COLUMN "costSnapshotAt" TIMESTAMPTZ(3);

-- ---------------------------------------------------------------------------
-- PaymentBatch / PaymentBatchOrder
-- ---------------------------------------------------------------------------
CREATE TABLE "PaymentBatch" (
    "id" TEXT NOT NULL,
    "reference" VARCHAR(30) NOT NULL,
    "title" VARCHAR(160),
    "storeId" TEXT NOT NULL,
    "accountingBatchId" TEXT,
    "totalCollected" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalCharges" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalRefunds" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalProductCost" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalOriginalExchangedCost" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "profitLossAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "isResolved" BOOLEAN NOT NULL DEFAULT false,
    "staleOrderCount" INTEGER NOT NULL DEFAULT 0,
    "lastSyncedAt" TIMESTAMPTZ(3),
    "lastSyncedById" TEXT,
    "lastSyncedByName" VARCHAR(150),
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "PaymentBatch_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PaymentBatch_reference_key" ON "PaymentBatch"("reference");
CREATE INDEX "PaymentBatch_storeId_createdAt_idx" ON "PaymentBatch"("storeId", "createdAt");
CREATE INDEX "PaymentBatch_accountingBatchId_idx" ON "PaymentBatch"("accountingBatchId");
CREATE INDEX "PaymentBatch_accountingBatchId_isResolved_idx" ON "PaymentBatch"("accountingBatchId", "isResolved");
ALTER TABLE "PaymentBatch" ADD CONSTRAINT "PaymentBatch_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentBatch" ADD CONSTRAINT "PaymentBatch_accountingBatchId_fkey" FOREIGN KEY ("accountingBatchId") REFERENCES "AccountingBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "PaymentBatchOrder" (
    "id" TEXT NOT NULL,
    "paymentBatchId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderCode" VARCHAR(30) NOT NULL,
    "totalCollected" DECIMAL(14,2) NOT NULL,
    "totalCharges" DECIMAL(14,2) NOT NULL,
    "netReceived" DECIMAL(14,2) NOT NULL,
    "totalRefunds" DECIMAL(14,2) NOT NULL,
    "productCost" DECIMAL(14,2) NOT NULL,
    "originalExchangedCost" DECIMAL(14,2) NOT NULL,
    "profitLoss" DECIMAL(14,2) NOT NULL,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "breakdown" JSONB NOT NULL,
    "snapshotAt" TIMESTAMPTZ(3) NOT NULL,
    "isStale" BOOLEAN NOT NULL DEFAULT false,
    "staleReason" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "PaymentBatchOrder_pkey" PRIMARY KEY ("id")
);
-- An order can belong to exactly one payment batch at a time.
CREATE UNIQUE INDEX "PaymentBatchOrder_orderId_key" ON "PaymentBatchOrder"("orderId");
CREATE INDEX "PaymentBatchOrder_paymentBatchId_idx" ON "PaymentBatchOrder"("paymentBatchId");
ALTER TABLE "PaymentBatchOrder" ADD CONSTRAINT "PaymentBatchOrder_paymentBatchId_fkey" FOREIGN KEY ("paymentBatchId") REFERENCES "PaymentBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaymentBatchOrder" ADD CONSTRAINT "PaymentBatchOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Expense: store scope
-- ---------------------------------------------------------------------------
ALTER TABLE "Expense" ADD COLUMN "storeId" TEXT;

UPDATE "Expense" e SET "storeId" = COALESCE(
  (SELECT us."storeId" FROM "UserStore" us WHERE us."userId" = e."createdById" ORDER BY us."isPrimary" DESC, us."createdAt" ASC LIMIT 1),
  (SELECT s."id" FROM "Store" s ORDER BY s."createdAt" ASC LIMIT 1)
)
WHERE e."storeId" IS NULL;

ALTER TABLE "Expense" ALTER COLUMN "storeId" SET NOT NULL;
CREATE INDEX "Expense_storeId_createdAt_idx" ON "Expense"("storeId", "createdAt");
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- AccountingBatch: store scope and payment-batch sources
-- ---------------------------------------------------------------------------
ALTER TABLE "AccountingBatch" ADD COLUMN "storeId" TEXT;
ALTER TABLE "AccountingBatch" ADD COLUMN "totalPaymentBatchProfitLoss" DECIMAL(14,2) NOT NULL DEFAULT 0;

UPDATE "AccountingBatch" ab SET "storeId" = COALESCE(
  (SELECT e."storeId" FROM "Expense" e WHERE e."accountingBatchId" = ab."id" LIMIT 1),
  (SELECT o."storeId" FROM "CourierPayment" cp
     JOIN "OrderPaymentAssociation" a ON a."courierPaymentId" = cp."id" AND a."isActive" = true
     JOIN "Order" o ON o."id" = a."orderId"
    WHERE cp."accountingBatchId" = ab."id" LIMIT 1),
  (SELECT o."storeId" FROM "InStorePayment" ip
     JOIN "OrderPaymentAssociation" a ON a."inStorePaymentId" = ip."id" AND a."isActive" = true
     JOIN "Order" o ON o."id" = a."orderId"
    WHERE ip."accountingBatchId" = ab."id" LIMIT 1),
  (SELECT s."id" FROM "Store" s ORDER BY s."createdAt" ASC LIMIT 1)
)
WHERE ab."storeId" IS NULL;

-- Closed batches keep the totals they were accounted with. Open batches are
-- rebuilt from their remaining sources (expenses only until a payment batch is
-- attached) so a summary never mixes an old source model with the new one.
UPDATE "AccountingBatch"
SET "totalPaymentBatchProfitLoss" = 0,
    "profitLossAmount" = ROUND(COALESCE((SELECT SUM(e."amount") FROM "Expense" e WHERE e."accountingBatchId" = "AccountingBatch"."id"), 0) * -1, 2)
WHERE "accountingStatus" = 'NOT_ACCOUNTED';

ALTER TABLE "AccountingBatch" ALTER COLUMN "storeId" SET NOT NULL;
CREATE INDEX "AccountingBatch_storeId_accountingStatus_idx" ON "AccountingBatch"("storeId", "accountingStatus");
ALTER TABLE "AccountingBatch" ADD CONSTRAINT "AccountingBatch_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountingBatch" DROP COLUMN "totalInStoreProfitLoss";
ALTER TABLE "AccountingBatch" DROP COLUMN "totalCourierPaymentProfitLoss";

-- ---------------------------------------------------------------------------
-- CourierPayment: provider reconciliation only
-- ---------------------------------------------------------------------------
ALTER TABLE "CourierPayment" DROP CONSTRAINT "CourierPayment_accountingBatchId_fkey";
ALTER TABLE "CourierPayment" DROP COLUMN "accountingBatchId";
ALTER TABLE "CourierPayment" DROP COLUMN "accountingStatus";
ALTER TABLE "CourierPayment" DROP COLUMN "profitLossAmount";

-- ---------------------------------------------------------------------------
-- OrderPaymentAssociation: courier-only owner, no per-consignment allocation
-- ---------------------------------------------------------------------------
ALTER TABLE "OrderPaymentAssociation" DROP CONSTRAINT "OrderPaymentAssociation_inStorePaymentId_fkey";
ALTER TABLE "OrderPaymentAssociation" DROP COLUMN "inStorePaymentId";
ALTER TABLE "OrderPaymentAssociation" DROP COLUMN "courierCollectedAmount";
ALTER TABLE "OrderPaymentAssociation" DROP COLUMN "allocatedDelivery";
ALTER TABLE "OrderPaymentAssociation" DROP COLUMN "allocatedCod";
ALTER TABLE "OrderPaymentAssociation" DROP COLUMN "allocatedOther";
ALTER TABLE "OrderPaymentAssociation" DROP COLUMN "allocatedReturn";

-- ---------------------------------------------------------------------------
-- Order: remove obsolete money caches (pricing inputs stay)
-- ---------------------------------------------------------------------------
ALTER TABLE "Order" DROP COLUMN "customerCollectable";
ALTER TABLE "Order" DROP COLUMN "amountPaid";
ALTER TABLE "Order" DROP COLUMN "collectedAmount";
ALTER TABLE "Order" DROP COLUMN "refundedAmount";
ALTER TABLE "Order" DROP COLUMN "exchangeItemCost";
ALTER TABLE "Order" DROP COLUMN "exchangeItemCostSnapshotAt";
ALTER TABLE "Order" DROP COLUMN "courierDeductionDelivery";
ALTER TABLE "Order" DROP COLUMN "courierDeductionCod";
ALTER TABLE "Order" DROP COLUMN "courierDeductionOther";
ALTER TABLE "Order" DROP COLUMN "courierDeductionReturn";
ALTER TABLE "Order" DROP COLUMN "profitLossAmount";
ALTER TABLE "Order" DROP COLUMN "profitLossResolved";
ALTER TABLE "Order" DROP COLUMN "resolvedLineItemCost";

-- ---------------------------------------------------------------------------
-- InStorePayment: removed entirely (counter sales collect through OrderCollection)
-- ---------------------------------------------------------------------------
DROP TABLE "InStorePayment";
