CREATE TYPE "AccountingStatus" AS ENUM ('NOT_ACCOUNTED', 'ACCOUNTED');
CREATE TYPE "ExpenseType" AS ENUM ('ADVERTISEMENT', 'SALARY', 'PACKAGING_MATERIALS', 'RENT', 'OTHER');

ALTER TABLE "Order"
  ADD COLUMN "exchangeItemCost" DECIMAL(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN "exchangeItemCostSnapshotAt" TIMESTAMPTZ(3);

ALTER TABLE "CourierPayment"
  ADD COLUMN "profitLossAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN "accountingStatus" "AccountingStatus" NOT NULL DEFAULT 'NOT_ACCOUNTED',
  ADD COLUMN "accountingBatchId" TEXT;

ALTER TABLE "OrderPaymentAssociation"
  ALTER COLUMN "courierPaymentId" DROP NOT NULL,
  ADD COLUMN "inStorePaymentId" TEXT;

CREATE TABLE "AccountingBatch" (
  "id" TEXT NOT NULL,
  "reference" VARCHAR(30) NOT NULL,
  "accountingPeriod" VARCHAR(7) NOT NULL,
  "accountingStatus" "AccountingStatus" NOT NULL DEFAULT 'NOT_ACCOUNTED',
  "totalInStoreProfitLoss" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "totalCourierPaymentProfitLoss" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "totalExpenses" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "profitLossAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "createdById" TEXT,
  "createdByName" VARCHAR(150),
  "finalizedAt" TIMESTAMPTZ(3),
  "finalizedById" TEXT,
  "finalizedByName" VARCHAR(150),
  "lastRevertedAt" TIMESTAMPTZ(3),
  "lastRevertedById" TEXT,
  "lastRevertedByName" VARCHAR(150),
  "lastReversalReason" VARCHAR(500),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "AccountingBatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InStorePayment" (
  "id" TEXT NOT NULL,
  "reference" VARCHAR(30) NOT NULL,
  "totalCollected" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "profitLossAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "accountingStatus" "AccountingStatus" NOT NULL DEFAULT 'NOT_ACCOUNTED',
  "accountingBatchId" TEXT,
  "createdById" TEXT,
  "createdByName" VARCHAR(150),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "InStorePayment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Expense" (
  "id" TEXT NOT NULL,
  "type" "ExpenseType" NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "notes" VARCHAR(1000),
  "salaryUserId" TEXT,
  "accountingStatus" "AccountingStatus" NOT NULL DEFAULT 'NOT_ACCOUNTED',
  "accountingBatchId" TEXT,
  "createdById" TEXT,
  "createdByName" VARCHAR(150),
  "updatedById" TEXT,
  "updatedByName" VARCHAR(150),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AccountingBatch_reference_key" ON "AccountingBatch"("reference");
CREATE INDEX "AccountingBatch_accountingStatus_createdAt_idx" ON "AccountingBatch"("accountingStatus", "createdAt");
CREATE INDEX "AccountingBatch_accountingPeriod_idx" ON "AccountingBatch"("accountingPeriod");

CREATE UNIQUE INDEX "InStorePayment_reference_key" ON "InStorePayment"("reference");
CREATE INDEX "InStorePayment_accountingStatus_accountingBatchId_idx" ON "InStorePayment"("accountingStatus", "accountingBatchId");
CREATE INDEX "InStorePayment_createdAt_idx" ON "InStorePayment"("createdAt");

CREATE INDEX "Expense_accountingStatus_accountingBatchId_idx" ON "Expense"("accountingStatus", "accountingBatchId");
CREATE INDEX "Expense_createdAt_idx" ON "Expense"("createdAt");
CREATE INDEX "Expense_salaryUserId_idx" ON "Expense"("salaryUserId");
CREATE INDEX "OrderPaymentAssociation_inStorePaymentId_idx" ON "OrderPaymentAssociation"("inStorePaymentId");
CREATE INDEX "CourierPayment_accountingStatus_accountingBatchId_idx" ON "CourierPayment"("accountingStatus", "accountingBatchId");

ALTER TABLE "OrderPaymentAssociation"
  ADD CONSTRAINT "OrderPaymentAssociation_payment_owner_check"
    CHECK (num_nonnulls("courierPaymentId", "inStorePaymentId") = 1);

ALTER TABLE "OrderPaymentAssociation"
  ADD CONSTRAINT "OrderPaymentAssociation_inStorePaymentId_fkey"
    FOREIGN KEY ("inStorePaymentId") REFERENCES "InStorePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CourierPayment"
  ADD CONSTRAINT "CourierPayment_accountingBatchId_fkey"
    FOREIGN KEY ("accountingBatchId") REFERENCES "AccountingBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InStorePayment"
  ADD CONSTRAINT "InStorePayment_accountingBatchId_fkey"
    FOREIGN KEY ("accountingBatchId") REFERENCES "AccountingBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Expense"
  ADD CONSTRAINT "Expense_salaryUserId_fkey"
    FOREIGN KEY ("salaryUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Expense_accountingBatchId_fkey"
    FOREIGN KEY ("accountingBatchId") REFERENCES "AccountingBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "Permission" ("id", "key", "label", "group", "adminOnly") VALUES
  ('perm_expenses_view', 'expenses.view', 'View expenses', 'Expenses', FALSE),
  ('perm_expenses_create', 'expenses.create', 'Create expenses', 'Expenses', FALSE),
  ('perm_expenses_edit', 'expenses.edit', 'Edit expenses', 'Expenses', FALSE),
  ('perm_expenses_delete', 'expenses.delete', 'Delete expenses', 'Expenses', FALSE),
  ('perm_payments_in_store_view', 'payments.in_store.view', 'View in-store payments', 'In-Store Payments', FALSE),
  ('perm_payments_in_store_create', 'payments.in_store.create', 'Create in-store payments', 'In-Store Payments', FALSE),
  ('perm_payments_in_store_manage', 'payments.in_store.manage', 'Manage in-store payment associations', 'In-Store Payments', FALSE),
  ('perm_accounting_batches_view', 'accounting_batches.view', 'View accounting batches', 'Accounting Batches', FALSE),
  ('perm_accounting_batches_create', 'accounting_batches.create', 'Create accounting batches', 'Accounting Batches', FALSE),
  ('perm_accounting_batches_finalize', 'accounting_batches.finalize', 'Finalize accounting batches', 'Accounting Batches', FALSE),
  ('perm_accounting_batches_revert', 'accounting_batches.revert', 'Revert accounted batches (elevated)', 'Accounting Batches', TRUE),
  ('perm_accounting_batches_delete', 'accounting_batches.delete', 'Delete unaccounted accounting batches', 'Accounting Batches', FALSE)
ON CONFLICT ("key") DO NOTHING;
