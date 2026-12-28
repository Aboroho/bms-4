-- BMS first-production baseline migration.
--
-- Generated with Prisma 7 (`prisma migrate diff --from-empty --to-schema
-- prisma/schema.prisma --script`) so the complete current schema — every
-- table, enum, index, unique/foreign-key constraint and default — can be
-- created from an empty PostgreSQL database. Verified at creation time to be
-- exactly equivalent to the previous migration history applied in order
-- (empty `migrate diff` from those migrations to the schema).
--
-- The final section preserves the database-only objects the Prisma schema
-- cannot express, carried over unchanged from the previous history:
--   * "InventoryMovement_exact_typed_line_ref" CHECK constraint — each
--     inventory movement references exactly the line its reference type allows.
--   * "ReadyParcelBatch_one_unfinished_per_store" partial unique index — at
--     most one unfinished (IN_PROGRESS/PAUSED) ready-parcel batch per store.
--   * `bms_enqueue_order_cache_invalidation` / `bms_order_cache_row_trigger`
--     functions and their `bms_order_cache_*` triggers — transactional
--     invalidation of the optional order-detail cache via OrderCacheOutbox.
--
-- Data backfills from the previous history are intentionally NOT carried
-- over: a first-production database starts empty.
--
-- Every foreign-key column carries a leading index (the gaps found by
-- the first-production consistency audit were added to the schema),
-- so FK joins and cascade deletes never seq-scan.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "RecordStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "EcommerceCatalogMode" AS ENUM ('ALL_ACTIVE', 'SELECTED');

-- CreateEnum
CREATE TYPE "EcommercePaymentMethod" AS ENUM ('COD', 'BKASH', 'SSLCOMMERZ');

-- CreateEnum
CREATE TYPE "EcommercePaymentEnvironment" AS ENUM ('SANDBOX', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "EcommercePaymentStatus" AS ENUM ('UNPAID', 'INITIATING', 'PENDING', 'VERIFYING', 'PAID', 'FAILED', 'CANCELLED', 'EXPIRED', 'REVIEW');

-- CreateEnum
CREATE TYPE "EcommercePaymentProvider" AS ENUM ('BKASH', 'SSLCOMMERZ');

-- CreateEnum
CREATE TYPE "EcommerceReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "StoreType" AS ENUM ('STORE', 'WAREHOUSE');

-- CreateEnum
CREATE TYPE "ReadyParcelBatchStatus" AS ENUM ('IN_PROGRESS', 'PAUSED', 'COMPLETED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "ReadyParcelDecision" AS ENUM ('UNPROCESSED', 'PACKAGED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "ProductType" AS ENUM ('REGULAR', 'VARIANT');

-- CreateEnum
CREATE TYPE "OrderChannel" AS ENUM ('FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE');

-- CreateEnum
CREATE TYPE "OrderLabelType" AS ENUM ('DANGER', 'ATTENTION', 'POSITIVE', 'GENERAL');

-- CreateEnum
CREATE TYPE "OrderLabelSource" AS ENUM ('MANUAL', 'SYSTEM');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED', 'PD_PROCESSING', 'PX_PROCESSING', 'PARTIALLY_EXCHANGED', 'PARTIALLY_DELIVERED', 'MIXED');

-- CreateEnum
CREATE TYPE "OrderLineStatus" AS ENUM ('PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CourierStatus" AS ENUM ('NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('NOT_APPLICABLE', 'UNSETTLED', 'IN_PAYMENT', 'SETTLED');

-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('PENDING', 'PARTIALLY_RECEIVED', 'COMPLETE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('UNPAID', 'UNVERIFIED', 'PAID', 'PARTIAL', 'CANCELLED_PAYMENT');

-- CreateEnum
CREATE TYPE "AccountingStatus" AS ENUM ('NOT_ACCOUNTED', 'ACCOUNTED');

-- CreateEnum
CREATE TYPE "CollectionSource" AS ENUM ('MANUAL', 'COURIER', 'ONLINE');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER');

-- CreateEnum
CREATE TYPE "ChargeType" AS ENUM ('COURIER_DELIVERY', 'COURIER_COD', 'COURIER_OTHER', 'COURIER_RETURN', 'MANUAL', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ChargeSource" AS ENUM ('COURIER', 'MANUAL', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ExpenseType" AS ENUM ('ADVERTISEMENT', 'SALARY', 'PACKAGING_MATERIALS', 'RENT', 'OTHER');

-- CreateEnum
CREATE TYPE "InventoryBucket" AS ENUM ('NULL', 'IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST');

-- CreateEnum
CREATE TYPE "InventoryMovementType" AS ENUM ('PURCHASE_ORDER', 'PURCHASE_RECEIPT', 'PURCHASE_COMPLETION', 'INVENTORY_TRANSFER', 'INVENTORY_ADJUSTMENT', 'ORDER_STATUS', 'EXCHANGE', 'REVERSAL', 'REFERENCE_STOCK');

-- CreateEnum
CREATE TYPE "InventoryAdjustmentStatus" AS ENUM ('DRAFT', 'POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "AdjustmentReasonKind" AS ENUM ('STOCK_COUNT', 'LOST', 'FOUND', 'SAMPLE_GIFT', 'WRITE_OFF', 'DAMAGE_RECOVERY', 'OTHER');

-- CreateEnum
CREATE TYPE "RefundMethod" AS ENUM ('CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER');

-- CreateEnum
CREATE TYPE "ReturnReasonKind" AS ENUM ('CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN', 'OTHER');

-- CreateEnum
CREATE TYPE "RefundReasonKind" AS ENUM ('RETURNED_ITEM', 'PRICE_ADJUSTMENT', 'EXCHANGE_SETTLEMENT', 'EXCHANGE_GOODS_NOT_RETURNED', 'OTHER');

-- CreateEnum
CREATE TYPE "NotificationSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "CourierSyncStatus" AS ENUM ('OK', 'REQUIRED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "BulkOperationType" AS ENUM ('CONFIRM_ALL', 'DISPATCH_ALL', 'COURIER_ALL');

-- CreateEnum
CREATE TYPE "BulkOperationStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED');

-- CreateEnum
CREATE TYPE "BulkOperationCandidateState" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "CourierBookingAttemptState" AS ENUM ('SUBMITTING', 'SUCCEEDED', 'FAILED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "PermissionScope" AS ENUM ('GLOBAL', 'STORE');

-- CreateEnum
CREATE TYPE "PermissionRisk" AS ENUM ('STANDARD', 'ELEVATED', 'SYSTEM');

-- CreateEnum
CREATE TYPE "CategoryAttributeInputType" AS ENUM ('TEXT', 'SELECT');

-- CreateEnum
CREATE TYPE "WebhookAuthentication" AS ENUM ('NOT_CHECKED', 'VERIFIED', 'INVALID_SIGNATURE', 'MISSING_CREDENTIALS');

-- CreateEnum
CREATE TYPE "WebhookRequestOutcome" AS ENUM ('PENDING', 'PROCESSED', 'DUPLICATE', 'UNMATCHED', 'CONFLICT', 'REJECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "CommunicationPlatform" AS ENUM ('MESSENGER', 'INSTAGRAM', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "CommunicationAccountStatus" AS ENUM ('CONNECTED', 'ERROR', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "CommunicationProfileLookupStatus" AS ENUM ('NOT_ATTEMPTED', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "CommunicationDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "CommunicationMessageStatus" AS ENUM ('RECEIVED', 'PENDING', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED');

-- CreateEnum
CREATE TYPE "MediaStorageProvider" AS ENUM ('LOCAL', 'S3');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "email" VARCHAR(191) NOT NULL,
    "username" VARCHAR(60) NOT NULL,
    "phone" VARCHAR(30),
    "image" VARCHAR(500),
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "themePreference" VARCHAR(20),
    "lastLoginAt" TIMESTAMPTZ(3),
    "isSuperAdmin" BOOLEAN NOT NULL DEFAULT false,
    "globalRoleId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "token" VARCHAR(191) NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "ipAddress" VARCHAR(60),
    "userAgent" VARCHAR(300),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" VARCHAR(191) NOT NULL,
    "providerId" VARCHAR(60) NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMPTZ(3),
    "refreshTokenExpiresAt" TIMESTAMPTZ(3),
    "scope" VARCHAR(500),
    "password" VARCHAR(255),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Verification" (
    "id" TEXT NOT NULL,
    "identifier" VARCHAR(191) NOT NULL,
    "value" VARCHAR(191) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "scope" "PermissionScope" NOT NULL DEFAULT 'STORE',
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Permission" (
    "id" TEXT NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "label" VARCHAR(150) NOT NULL,
    "group" VARCHAR(60) NOT NULL,
    "description" VARCHAR(500) NOT NULL DEFAULT '',
    "scope" "PermissionScope" NOT NULL DEFAULT 'STORE',
    "riskLevel" "PermissionRisk" NOT NULL DEFAULT 'STANDARD',

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoleDependencyChoice" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "permissionKey" VARCHAR(100) NOT NULL,
    "chosenKey" VARCHAR(100) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RoleDependencyChoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserStoreRole" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserStoreRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Store" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "type" "StoreType" NOT NULL DEFAULT 'STORE',
    "address" VARCHAR(500),
    "phone" VARCHAR(30),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB,
    "defaultDeliveryCharge" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" TEXT,
    "deletedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Store_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreDeliveryChargeGroup" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "priority" INTEGER NOT NULL,
    "deliveryCharge" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StoreDeliveryChargeGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreDeliveryChargeDistrict" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "districtKey" VARCHAR(100) NOT NULL,

    CONSTRAINT "StoreDeliveryChargeDistrict_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StorePrintDocumentSetting" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "documentType" VARCHAR(40) NOT NULL,
    "configuration" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StorePrintDocumentSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Employee" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "phone" VARCHAR(30),
    "email" VARCHAR(191),
    "address" VARCHAR(500),
    "designation" VARCHAR(100),
    "joinDate" TIMESTAMPTZ(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "userId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppSetting" (
    "key" VARCHAR(100) NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "BarcodeSequence" (
    "id" VARCHAR(30) NOT NULL,
    "counter" INTEGER NOT NULL,

    CONSTRAINT "BarcodeSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceSite" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "publicBaseUrl" VARCHAR(500),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "logoUrl" VARCHAR(1000),
    "contactEmail" VARCHAR(191),
    "contactPhone" VARCHAR(30),
    "seoTitle" VARCHAR(200),
    "seoDescription" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceSite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceSiteConfig" (
    "siteId" TEXT NOT NULL,
    "orderStoreId" TEXT,
    "allowLowStockOrders" BOOLEAN NOT NULL DEFAULT true,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "codEnabled" BOOLEAN NOT NULL DEFAULT true,
    "guestCheckoutEnabled" BOOLEAN NOT NULL DEFAULT true,
    "catalogMode" "EcommerceCatalogMode" NOT NULL DEFAULT 'ALL_ACTIVE',
    "preorderMessage" VARCHAR(500) NOT NULL DEFAULT 'This item is available for pre-order. We will confirm your order and expected delivery time shortly.',
    "metaFeedEnabled" BOOLEAN NOT NULL DEFAULT false,
    "metaFeedTitle" VARCHAR(150),
    "metaFeedDescription" VARCHAR(500),
    "trackingWebhookUrl" VARCHAR(1000),
    "trackingWebhookSecret" TEXT,
    "feedTokenHash" CHAR(64),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceSiteConfig_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "EcommerceSiteStore" (
    "siteId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcommerceSiteStore_pkey" PRIMARY KEY ("siteId","storeId")
);

-- CreateTable
CREATE TABLE "EcommerceSiteProduct" (
    "siteId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceSiteProduct_pkey" PRIMARY KEY ("siteId","productId")
);

-- CreateTable
CREATE TABLE "EcommerceApiCredential" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "keyPrefix" VARCHAR(32) NOT NULL,
    "secretHash" CHAR(64) NOT NULL,
    "secretCiphertext" TEXT,
    "scopes" JSONB NOT NULL,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "createdById" VARCHAR(60),
    "createdByName" VARCHAR(150),
    "expiresAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcommerceApiCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceCustomerAccount" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "email" VARCHAR(191),
    "phone" VARCHAR(30),
    "passwordHash" VARCHAR(255) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceCustomerAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceCustomerSession" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcommerceCustomerSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceOrder" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "customerAccountId" TEXT,
    "externalOrderId" VARCHAR(120),
    "requestHash" CHAR(64),
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "paymentMethod" "EcommercePaymentMethod" NOT NULL DEFAULT 'COD',
    "paymentStatus" "EcommercePaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcommerceOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceIdempotencyRecord" (
    "siteId" TEXT NOT NULL,
    "key" VARCHAR(120) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "orderId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceIdempotencyRecord_pkey" PRIMARY KEY ("siteId","key")
);

-- CreateTable
CREATE TABLE "EcommerceTrackingLog" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sourceId" VARCHAR(160) NOT NULL,
    "eventType" VARCHAR(60) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" VARCHAR(60),
    "leaseExpiresAt" TIMESTAMPTZ(3),
    "lastHttpStatus" INTEGER,
    "lastError" VARCHAR(500),
    "deliveredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceTrackingLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceTrackingConfig" (
    "siteId" TEXT NOT NULL,
    "metaEnabled" BOOLEAN NOT NULL DEFAULT false,
    "metaPixelId" VARCHAR(100),
    "metaAccessTokenEncrypted" TEXT,
    "googleEnabled" BOOLEAN NOT NULL DEFAULT false,
    "googleMeasurementId" VARCHAR(100),
    "googleApiSecretEncrypted" TEXT,
    "tiktokEnabled" BOOLEAN NOT NULL DEFAULT false,
    "tiktokPixelId" VARCHAR(100),
    "tiktokAccessTokenEncrypted" TEXT,
    "eventToggles" JSONB,
    "dataMapping" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceTrackingConfig_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "EcommerceTrackingEvent" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "orderId" TEXT,
    "platform" VARCHAR(20) NOT NULL,
    "eventName" VARCHAR(60) NOT NULL,
    "eventId" VARCHAR(160) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" VARCHAR(60),
    "leaseExpiresAt" TIMESTAMPTZ(3),
    "lastHttpStatus" INTEGER,
    "lastError" VARCHAR(500),
    "deliveredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceTrackingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceCart" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "customerAccountId" TEXT,
    "tokenHash" CHAR(64) NOT NULL,
    "items" JSONB NOT NULL,
    "couponCode" VARCHAR(80),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceCart_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceCoupon" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "discountType" VARCHAR(10) NOT NULL,
    "discountValue" DECIMAL(14,2) NOT NULL,
    "minSubtotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "startsAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "maxUses" INTEGER,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceCoupon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommercePaymentConfig" (
    "siteId" TEXT NOT NULL,
    "bkashEnabled" BOOLEAN NOT NULL DEFAULT false,
    "bkashEnvironment" "EcommercePaymentEnvironment" NOT NULL DEFAULT 'SANDBOX',
    "bkashAppKeyEncrypted" TEXT,
    "bkashAppSecretEncrypted" TEXT,
    "bkashUsernameEncrypted" TEXT,
    "bkashPasswordEncrypted" TEXT,
    "bkashAccessTokenEncrypted" TEXT,
    "bkashRefreshTokenEncrypted" TEXT,
    "bkashAccessTokenExpiresAt" TIMESTAMPTZ(3),
    "bkashRefreshTokenExpiresAt" TIMESTAMPTZ(3),
    "bkashTokenLeaseToken" VARCHAR(60),
    "bkashTokenLeaseExpiresAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommercePaymentConfig_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "EcommerceBkashTokenBudget" (
    "applicationKeyHash" CHAR(64) NOT NULL,
    "environment" "EcommercePaymentEnvironment" NOT NULL,
    "windowStartedAt" TIMESTAMPTZ(3) NOT NULL,
    "callsInWindow" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceBkashTokenBudget_pkey" PRIMARY KEY ("applicationKeyHash","environment")
);

-- CreateTable
CREATE TABLE "EcommercePayment" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "provider" "EcommercePaymentProvider" NOT NULL DEFAULT 'BKASH',
    "status" "EcommercePaymentStatus" NOT NULL DEFAULT 'INITIATING',
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "merchantInvoiceNumber" VARCHAR(120) NOT NULL,
    "providerPaymentId" VARCHAR(120),
    "providerTransactionId" VARCHAR(80),
    "callbackSignatureHash" CHAR(64),
    "callbackStateHash" CHAR(64) NOT NULL,
    "statusTokenHash" CHAR(64) NOT NULL,
    "redirectUrlEncrypted" TEXT,
    "returnOrigin" VARCHAR(500) NOT NULL,
    "returnPath" VARCHAR(500) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "verifiedAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommercePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceAnalyticsConfig" (
    "siteId" TEXT NOT NULL,
    "publicTokenHash" CHAR(64),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceAnalyticsConfig_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "EcommerceVisitorSession" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "visitorHash" CHAR(64) NOT NULL,
    "sessionHash" CHAR(64) NOT NULL,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceVisitorSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StorePaymentConfig" (
    "storeId" TEXT NOT NULL,
    "codEnabled" BOOLEAN NOT NULL DEFAULT true,
    "bkashEnabled" BOOLEAN NOT NULL DEFAULT false,
    "sslcommerzEnabled" BOOLEAN NOT NULL DEFAULT false,
    "environment" "EcommercePaymentEnvironment" NOT NULL DEFAULT 'SANDBOX',
    "bkashAppKeyEncrypted" TEXT,
    "bkashAppSecretEncrypted" TEXT,
    "bkashUsernameEncrypted" TEXT,
    "bkashPasswordEncrypted" TEXT,
    "bkashAccessTokenEncrypted" TEXT,
    "bkashRefreshTokenEncrypted" TEXT,
    "bkashAccessTokenExpiresAt" TIMESTAMPTZ(3),
    "bkashRefreshTokenExpiresAt" TIMESTAMPTZ(3),
    "bkashTokenLeaseToken" VARCHAR(60),
    "bkashTokenLeaseExpiresAt" TIMESTAMPTZ(3),
    "sslczStoreIdEncrypted" TEXT,
    "sslczStorePassEncrypted" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedById" VARCHAR(60),
    "updatedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StorePaymentConfig_pkey" PRIMARY KEY ("storeId")
);

-- CreateTable
CREATE TABLE "EcommercePage" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "slug" VARCHAR(160) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "content" TEXT NOT NULL,
    "seoTitle" VARCHAR(200),
    "seoDescription" VARCHAR(500),
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMPTZ(3),
    "createdByName" VARCHAR(150),
    "updatedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommercePage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceBanner" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "title" VARCHAR(200),
    "description" VARCHAR(500),
    "imageUrl" VARCHAR(1000) NOT NULL,
    "mobileImageUrl" VARCHAR(1000),
    "altText" VARCHAR(200) NOT NULL,
    "ctaText" VARCHAR(80),
    "ctaUrl" VARCHAR(1000),
    "placement" VARCHAR(60) NOT NULL DEFAULT 'hero',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startsAt" TIMESTAMPTZ(3),
    "endsAt" TIMESTAMPTZ(3),
    "createdByName" VARCHAR(150),
    "updatedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceBanner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceProductReview" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "customerAccountId" TEXT,
    "orderId" TEXT,
    "rating" INTEGER NOT NULL,
    "title" VARCHAR(200),
    "body" VARCHAR(2000) NOT NULL,
    "authorName" VARCHAR(150) NOT NULL,
    "verifiedPurchase" BOOLEAN NOT NULL DEFAULT false,
    "status" "EcommerceReviewStatus" NOT NULL DEFAULT 'PENDING',
    "moderatedByName" VARCHAR(150),
    "moderatedAt" TIMESTAMPTZ(3),
    "rejectionReason" VARCHAR(300),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceProductReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceWishlist" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "customerAccountId" TEXT,
    "guestTokenHash" CHAR(64),
    "expiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceWishlist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceWishlistItem" (
    "id" TEXT NOT NULL,
    "wishlistId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcommerceWishlistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommercePasswordResetToken" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcommercePasswordResetToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcommerceRateLimitCounter" (
    "key" VARCHAR(200) NOT NULL,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceRateLimitCounter_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(180) NOT NULL,
    "parentId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoryAttribute" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "inputType" "CategoryAttributeInputType" NOT NULL DEFAULT 'TEXT',
    "isFilterable" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CategoryAttribute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoryAttributeOption" (
    "id" TEXT NOT NULL,
    "categoryAttributeId" TEXT NOT NULL,
    "value" VARCHAR(100) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CategoryAttributeOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductCategoryAttribute" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "categoryAttributeId" TEXT NOT NULL,
    "optionId" TEXT,
    "value" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductCategoryAttribute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategorySizeGuide" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "title" VARCHAR(150),
    "notes" VARCHAR(500),
    "chart" JSONB NOT NULL,
    "updatedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CategorySizeGuide_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Brand" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(180) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Brand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attribute" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "supportsImages" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Attribute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttributeValue" (
    "id" TEXT NOT NULL,
    "attributeId" TEXT NOT NULL,
    "value" VARCHAR(100) NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "AttributeValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(180) NOT NULL,
    "baseSku" VARCHAR(80) NOT NULL,
    "productType" "ProductType" NOT NULL,
    "categoryId" TEXT NOT NULL,
    "brandId" TEXT,
    "shortDescription" TEXT,
    "shortDescriptionContent" JSONB,
    "shortDescriptionHtml" TEXT,
    "description" TEXT,
    "descriptionContent" JSONB,
    "descriptionHtml" TEXT,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "sellingPrice" DECIMAL(14,2) NOT NULL,
    "discountPrice" DECIMAL(14,2),
    "lowStockThreshold" INTEGER,
    "seoTitle" VARCHAR(200),
    "seoDescription" VARCHAR(400),
    "socialTitle" VARCHAR(200),
    "socialDescription" VARCHAR(400),
    "socialImage" VARCHAR(1000),
    "primaryImage" VARCHAR(1000),
    "weightGrams" INTEGER,
    "productLengthMm" INTEGER,
    "productWidthMm" INTEGER,
    "productHeightMm" INTEGER,
    "capacityMl" INTEGER,
    "strapDropMm" INTEGER,
    "countryOfOrigin" VARCHAR(80),
    "warrantyMonths" INTEGER,
    "warrantyDetails" VARCHAR(500),
    "sizeGuideOverride" JSONB,
    "metadata" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductSpecification" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "value" VARCHAR(400) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductSpecification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductTag" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "label" VARCHAR(60) NOT NULL,

    CONSTRAINT "ProductTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductImage" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "url" VARCHAR(1000) NOT NULL,
    "alt" VARCHAR(200),
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductAttribute" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "attributeId" TEXT NOT NULL,
    "imagePriority" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductAttribute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductAttributeValue" (
    "id" TEXT NOT NULL,
    "productAttributeId" TEXT NOT NULL,
    "attributeValueId" TEXT NOT NULL,
    "imageUrl" VARCHAR(1000),

    CONSTRAINT "ProductAttributeValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "sku" VARCHAR(80) NOT NULL,
    "barcode" CHAR(13),
    "label" VARCHAR(200) NOT NULL,
    "sellingPrice" DECIMAL(14,2),
    "discountPrice" DECIMAL(14,2),
    "discountDisabled" BOOLEAN NOT NULL DEFAULT false,
    "lowStockThreshold" INTEGER,
    "imageUrl" VARCHAR(1000),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariantAttribute" (
    "id" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "attributeId" TEXT NOT NULL,
    "attributeValueId" TEXT NOT NULL,

    CONSTRAINT "ProductVariantAttribute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockItem" (
    "id" TEXT NOT NULL,
    "sku" VARCHAR(80) NOT NULL,
    "barcode" CHAR(13),
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "title" VARCHAR(200) NOT NULL,
    "variantLabel" VARCHAR(200),
    "listPrice" DECIMAL(14,2) NOT NULL,
    "sellingPrice" DECIMAL(14,2) NOT NULL,
    "discountPrice" DECIMAL(14,2),
    "imageUrl" VARCHAR(1000),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lowStockThreshold" INTEGER,
    "currentCost" DECIMAL(14,2),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StockItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryBalance" (
    "id" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "storeId" TEXT,
    "bucket" "InventoryBucket" NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "InventoryBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryRack" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "updatedById" TEXT,
    "updatedByName" VARCHAR(150),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "InventoryRack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RackStock" (
    "id" TEXT NOT NULL,
    "rackId" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RackStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RackPending" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "pendingIn" INTEGER NOT NULL DEFAULT 0,
    "pendingOut" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RackPending_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReadyParcelBatch" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "status" "ReadyParcelBatchStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "currentSequence" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdByName" VARCHAR(150) NOT NULL,
    "resumedById" TEXT,
    "resumedByName" VARCHAR(150),
    "completedAt" TIMESTAMPTZ(3),
    "confirmedById" TEXT,
    "confirmedByName" VARCHAR(150),
    "pausedAt" TIMESTAMPTZ(3),
    "discardedAt" TIMESTAMPTZ(3),
    "discardedById" TEXT,
    "discardedByName" VARCHAR(150),
    "snapshot" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ReadyParcelBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReadyParcelBatchOrder" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "decision" "ReadyParcelDecision" NOT NULL DEFAULT 'UNPROCESSED',
    "orderSnapshot" JSONB NOT NULL,
    "savedAllocation" JSONB,
    "suggestion" JSONB NOT NULL,
    "movementIds" JSONB,
    "rackMutations" JSONB,
    "decisionAt" TIMESTAMPTZ(3),
    "decisionById" TEXT,
    "decisionByName" VARCHAR(150),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ReadyParcelBatchOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReadyParcelBatchEvent" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "eventType" VARCHAR(40) NOT NULL,
    "sequence" INTEGER,
    "fromDecision" VARCHAR(20),
    "toDecision" VARCHAR(20),
    "actorId" TEXT,
    "actorName" VARCHAR(150) NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReadyParcelBatchEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "id" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "sourceBucket" "InventoryBucket" NOT NULL,
    "destinationBucket" "InventoryBucket" NOT NULL,
    "sourceStoreId" TEXT,
    "destinationStoreId" TEXT,
    "quantity" INTEGER NOT NULL,
    "movementType" "InventoryMovementType" NOT NULL,
    "referenceType" VARCHAR(20) NOT NULL,
    "referenceId" VARCHAR(60) NOT NULL,
    "referenceNumber" VARCHAR(40),
    "orderLineId" TEXT,
    "purchaseLineId" TEXT,
    "receiptLineId" TEXT,
    "adjustmentLineId" TEXT,
    "transferLineId" TEXT,
    "operationId" VARCHAR(60) NOT NULL,
    "idempotencyKey" VARCHAR(120),
    "reason" VARCHAR(500),
    "reversesMovementId" VARCHAR(60),
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "sourceAfter" INTEGER,
    "destinationAfter" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryAdjustment" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "storeId" TEXT NOT NULL,
    "adjustmentDate" TIMESTAMPTZ(3) NOT NULL,
    "reasonKind" "AdjustmentReasonKind" NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "note" VARCHAR(500),
    "status" "InventoryAdjustmentStatus" NOT NULL DEFAULT 'DRAFT',
    "reversesAdjustmentId" VARCHAR(60),
    "postedAt" TIMESTAMPTZ(3),
    "postedById" TEXT,
    "postedByName" VARCHAR(150),
    "approvedAt" TIMESTAMPTZ(3),
    "approvedById" TEXT,
    "approvedByName" VARCHAR(150),
    "reversedAt" TIMESTAMPTZ(3),
    "reversedById" TEXT,
    "reversedByName" VARCHAR(150),
    "reversalReason" VARCHAR(500),
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "idempotencyKey" VARCHAR(80),
    "version" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "InventoryAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryAdjustmentLine" (
    "id" TEXT NOT NULL,
    "adjustmentId" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "sourceBucket" "InventoryBucket" NOT NULL,
    "destinationBucket" "InventoryBucket" NOT NULL,
    "storeId" TEXT,
    "quantity" INTEGER NOT NULL,
    "reason" VARCHAR(500),
    "position" INTEGER NOT NULL DEFAULT 0,
    "movementIds" JSONB,
    "metadata" JSONB,

    CONSTRAINT "InventoryAdjustmentLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transfer" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "fromStoreId" TEXT NOT NULL,
    "toStoreId" TEXT NOT NULL,
    "transferDate" TIMESTAMPTZ(3) NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'POSTED',
    "note" VARCHAR(500),
    "postedAt" TIMESTAMPTZ(3),
    "postedById" TEXT,
    "postedByName" VARCHAR(150),
    "reversedAt" TIMESTAMPTZ(3),
    "reversedById" TEXT,
    "reversedByName" VARCHAR(150),
    "reversalReason" VARCHAR(500),
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "idempotencyKey" VARCHAR(80),
    "version" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferLine" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "snapshotTitle" VARCHAR(200) NOT NULL,
    "snapshotSku" VARCHAR(80) NOT NULL,
    "snapshotVariantLabel" VARCHAR(200),
    "movementIds" JSONB,

    CONSTRAINT "TransferLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "contactPerson" VARCHAR(200),
    "phone" VARCHAR(30),
    "email" VARCHAR(191),
    "address" VARCHAR(500),
    "note" VARCHAR(1000),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Purchase" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "status" "PurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "storeId" TEXT NOT NULL,
    "purchaseDate" TIMESTAMPTZ(3) NOT NULL,
    "vendorId" TEXT,
    "vendorName" VARCHAR(200),
    "vendorContactPerson" VARCHAR(200),
    "vendorPhone" VARCHAR(30),
    "vendorEmail" VARCHAR(191),
    "vendorAddress" VARCHAR(500),
    "invoiceNo" VARCHAR(100),
    "declaredTotal" DECIMAL(14,2),
    "extraCharge" DECIMAL(14,2),
    "note" VARCHAR(1000),
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "completedAt" TIMESTAMPTZ(3),
    "completedById" TEXT,
    "completedByName" VARCHAR(150),
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelledById" TEXT,
    "cancelledByName" VARCHAR(150),
    "cancelReason" VARCHAR(500),
    "idempotencyKey" VARCHAR(80),
    "version" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Purchase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseLine" (
    "id" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "orderedQuantity" INTEGER NOT NULL,
    "receivedQuantity" INTEGER NOT NULL DEFAULT 0,
    "lostQuantity" INTEGER NOT NULL DEFAULT 0,
    "extraReceivedQuantity" INTEGER NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(14,2),
    "snapshotTitle" VARCHAR(200) NOT NULL,
    "snapshotSku" VARCHAR(80) NOT NULL,
    "snapshotVariantLabel" VARCHAR(200),
    "position" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,

    CONSTRAINT "PurchaseLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseReceipt" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL,
    "note" VARCHAR(500),
    "receivedById" TEXT,
    "receivedByName" VARCHAR(150),
    "idempotencyKey" VARCHAR(80),
    "metadata" JSONB,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" TEXT,
    "deletedByName" VARCHAR(150),
    "deleteReason" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseReceiptLine" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "purchaseLineId" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "isExtraReceived" BOOLEAN NOT NULL DEFAULT false,
    "unitCost" DECIMAL(14,2) NOT NULL,
    "lineTotal" DECIMAL(14,2) NOT NULL,
    "snapshotTitle" VARCHAR(200) NOT NULL,
    "snapshotSku" VARCHAR(80) NOT NULL,
    "metadata" JSONB,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" TEXT,
    "deletedByName" VARCHAR(150),
    "deleteReason" VARCHAR(500),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "primaryPhone" VARCHAR(30),
    "altPhone" VARCHAR(30),
    "email" VARCHAR(191),
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "notes" VARCHAR(1000),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerAddress" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "label" VARCHAR(80),
    "addressLine" VARCHAR(500) NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "upazila" VARCHAR(100),
    "postCode" VARCHAR(20),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "channel" "OrderChannel" NOT NULL DEFAULT 'FACEBOOK',
    "storeId" TEXT NOT NULL,
    "orderDate" TIMESTAMPTZ(3) NOT NULL,
    "holdUntil" TIMESTAMPTZ(3),
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "courierStatus" "CourierStatus" NOT NULL DEFAULT 'NOT_BOOKED',
    "settlementStatus" "SettlementStatus" NOT NULL DEFAULT 'UNSETTLED',
    "customerId" TEXT,
    "customerName" VARCHAR(150) NOT NULL,
    "customerPhone" VARCHAR(30),
    "customerAltPhone" VARCHAR(30),
    "deliveryAddress" VARCHAR(500),
    "deliveryDistrict" VARCHAR(100),
    "deliveryUpazila" VARCHAR(100),
    "deliveryNote" VARCHAR(500),
    "internalNote" VARCHAR(1000),
    "courierNote" VARCHAR(500),
    "grossAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "lineDiscountTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "orderDiscountType" VARCHAR(10),
    "orderDiscountValue" DECIMAL(14,2),
    "orderDiscountAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "deliveryCharge" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "isPriceOverridden" BOOLEAN NOT NULL DEFAULT false,
    "attentionNeeded" BOOLEAN NOT NULL DEFAULT false,
    "attentionNeededAt" TIMESTAMPTZ(3),
    "attentionNeededResolvedAt" TIMESTAMPTZ(3),
    "attentionNeededResolvedById" VARCHAR(60),
    "attentionNeededResolution" VARCHAR(500),
    "courierSyncStatus" "CourierSyncStatus" NOT NULL DEFAULT 'OK',
    "courierSyncNote" VARCHAR(1000),
    "hasIncompleteCost" BOOLEAN NOT NULL DEFAULT false,
    "originalOrderId" TEXT,
    "isExchange" BOOLEAN NOT NULL DEFAULT false,
    "readyParcelRackOutBatchId" TEXT,
    "packagedAt" TIMESTAMPTZ(3),
    "packagedById" TEXT,
    "packagedByName" VARCHAR(150),
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "confirmedAt" TIMESTAMPTZ(3),
    "dispatchedAt" TIMESTAMPTZ(3),
    "deliveredAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelReason" VARCHAR(500),
    "idempotencyKey" VARCHAR(80),
    "version" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderLabel" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "text" VARCHAR(100) NOT NULL,
    "normalizedText" VARCHAR(100) NOT NULL,
    "type" "OrderLabelType" NOT NULL,
    "source" "OrderLabelSource" NOT NULL DEFAULT 'MANUAL',
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderLabel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderLine" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "productTitle" VARCHAR(200) NOT NULL,
    "variantLabel" VARCHAR(200),
    "sku" VARCHAR(80) NOT NULL,
    "imageUrl" VARCHAR(1000),
    "productType" "ProductType" NOT NULL,
    "listPrice" DECIMAL(14,2) NOT NULL,
    "attributesSnapshot" JSONB,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "isPriceOverridden" BOOLEAN NOT NULL DEFAULT false,
    "discountType" VARCHAR(10),
    "discountValue" DECIMAL(14,2),
    "lineDiscount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL(14,2) NOT NULL,
    "status" "OrderLineStatus" NOT NULL DEFAULT 'PENDING',
    "productCostSnapshot" DECIMAL(14,2),
    "costSnapshotAt" TIMESTAMPTZ(3),
    "returnedQuantity" INTEGER NOT NULL DEFAULT 0,
    "exchangedQuantity" INTEGER NOT NULL DEFAULT 0,
    "transitStoreId" TEXT,
    "sourceOrderLineId" TEXT,
    "splitFromPosition" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderStatusHistory" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "fromStatus" VARCHAR(40),
    "toStatus" VARCHAR(40) NOT NULL,
    "scope" VARCHAR(20) NOT NULL DEFAULT 'ORDER',
    "orderLineId" VARCHAR(30),
    "quantity" INTEGER,
    "reason" VARCHAR(500),
    "note" VARCHAR(500),
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderDeliveryLog" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "event" VARCHAR(60) NOT NULL,
    "detail" VARCHAR(1000),
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "courierEventId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderDeliveryLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnEntry" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reasonKind" "ReturnReasonKind" NOT NULL,
    "note" VARCHAR(500),
    "status" VARCHAR(30) NOT NULL DEFAULT 'RETURN_PROCESSING',
    "transitStoreId" TEXT,
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ReturnEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExchangeLink" (
    "id" TEXT NOT NULL,
    "originalOrderId" TEXT NOT NULL,
    "originalLineId" TEXT NOT NULL,
    "exchangeOrderId" TEXT,
    "quantity" INTEGER NOT NULL,
    "originalUnitCostSnapshot" DECIMAL(14,2),
    "originalCostSnapshot" DECIMAL(14,2),
    "costSnapshotAt" TIMESTAMPTZ(3),
    "status" VARCHAR(20) NOT NULL DEFAULT 'PROCESSING',
    "transitStoreId" TEXT,
    "acceptedAt" TIMESTAMPTZ(3),
    "acceptedById" TEXT,
    "acceptedByName" VARCHAR(150),
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "reversalReason" VARCHAR(500),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ExchangeLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderLineId" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "refundDate" TIMESTAMPTZ(3) NOT NULL,
    "method" "RefundMethod" NOT NULL,
    "reasonKind" "RefundReasonKind" NOT NULL,
    "note" VARCHAR(500),
    "isOverride" BOOLEAN NOT NULL DEFAULT false,
    "overrideReason" VARCHAR(500),
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "editedAt" TIMESTAMPTZ(3),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierAccount" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "apiKey" VARCHAR(1000),
    "secretKey" VARCHAR(1000),
    "baseUrl" VARCHAR(1000),
    "webhookUrl" VARCHAR(300),
    "webhookSecret" VARCHAR(1000),
    "providerFields" JSONB,
    "paymentApiPath" VARCHAR(1000),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CourierAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierConsignment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "consignmentId" VARCHAR(80),
    "trackingCode" VARCHAR(80),
    "trackingUrl" VARCHAR(300),
    "status" VARCHAR(40) NOT NULL DEFAULT 'BOOKED',
    "recipientName" VARCHAR(150) NOT NULL,
    "recipientPhone" VARCHAR(30) NOT NULL,
    "recipientAddress" VARCHAR(500) NOT NULL,
    "codAmount" DECIMAL(14,2) NOT NULL,
    "note" VARCHAR(500),
    "requestPayload" JSONB,
    "responsePayload" JSONB,
    "submittedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedById" TEXT,
    "cancelledAt" TIMESTAMPTZ(3),
    "metadata" JSONB,

    CONSTRAINT "CourierConsignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BulkOperation" (
    "id" TEXT NOT NULL,
    "type" "BulkOperationType" NOT NULL,
    "status" "BulkOperationStatus" NOT NULL DEFAULT 'PENDING',
    "storeId" TEXT,
    "storeIds" JSONB NOT NULL,
    "provider" VARCHAR(40),
    "consignmentIds" JSONB,
    "initiatedById" TEXT NOT NULL,
    "initiatedByName" VARCHAR(150) NOT NULL,
    "candidateCount" INTEGER NOT NULL DEFAULT 0,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "unknownCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "BulkOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BulkOperationCandidate" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderCode" VARCHAR(30) NOT NULL,
    "state" "BulkOperationCandidateState" NOT NULL DEFAULT 'PENDING',
    "reason" VARCHAR(1000),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMPTZ(3),
    "processedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "BulkOperationCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierBookingAttempt" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "invoice" VARCHAR(150) NOT NULL,
    "state" "CourierBookingAttemptState" NOT NULL DEFAULT 'SUBMITTING',
    "consignmentId" VARCHAR(80),
    "trackingCode" VARCHAR(80),
    "requestPayload" JSONB,
    "responsePayload" JSONB,
    "error" VARCHAR(1000),
    "actorId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CourierBookingAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierEvent" (
    "id" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "providerEventId" VARCHAR(120) NOT NULL,
    "storeId" TEXT,
    "orderId" TEXT,
    "eventType" VARCHAR(60) NOT NULL,
    "normalizedStatus" VARCHAR(40),
    "rawStatus" VARCHAR(80),
    "consignmentId" VARCHAR(80),
    "invoice" VARCHAR(80),
    "trackingCode" VARCHAR(80),
    "providerOccurredAt" TIMESTAMPTZ(3),
    "payload" JSONB NOT NULL,
    "rawBodyHash" VARCHAR(64),
    "processingResult" VARCHAR(500),
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "signatureValid" BOOLEAN NOT NULL DEFAULT true,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CourierEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierWebhookRequest" (
    "id" TEXT NOT NULL,
    "storeId" TEXT,
    "courierAccountId" TEXT,
    "provider" VARCHAR(40) NOT NULL,
    "endpoint" VARCHAR(160) NOT NULL,
    "httpMethod" VARCHAR(10) NOT NULL,
    "contentType" VARCHAR(150),
    "userAgent" VARCHAR(300),
    "idempotencyKey" VARCHAR(200),
    "remoteIp" VARCHAR(64),
    "contentLength" INTEGER,
    "headers" JSONB,
    "authentication" "WebhookAuthentication" NOT NULL DEFAULT 'NOT_CHECKED',
    "authorizationProvided" BOOLEAN NOT NULL DEFAULT false,
    "signatureProvided" BOOLEAN NOT NULL DEFAULT false,
    "rawBody" TEXT,
    "rawBodyHash" VARCHAR(64),
    "bodyTruncated" BOOLEAN NOT NULL DEFAULT false,
    "bodyBytes" INTEGER,
    "jsonParsed" BOOLEAN NOT NULL DEFAULT false,
    "parseError" VARCHAR(500),
    "providerEventId" VARCHAR(120),
    "eventType" VARCHAR(60),
    "consignmentId" VARCHAR(80),
    "invoice" VARCHAR(80),
    "courierEventId" TEXT,
    "orderId" TEXT,
    "outcome" "WebhookRequestOutcome" NOT NULL DEFAULT 'PENDING',
    "httpStatus" INTEGER NOT NULL DEFAULT 0,
    "message" VARCHAR(500),
    "errorCode" VARCHAR(60),
    "changeSummary" JSONB,
    "processingStartedAt" TIMESTAMPTZ(3),
    "processingFinishedAt" TIMESTAMPTZ(3),
    "durationMs" INTEGER,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierWebhookRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierStatusOverride" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierStatusOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierPayment" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "courierAccountId" TEXT,
    "provider" VARCHAR(40) NOT NULL,
    "paymentId" VARCHAR(80) NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PAID',
    "apiStatus" VARCHAR(80),
    "apiStatusLabel" VARCHAR(120),
    "apiCreatedAt" TIMESTAMPTZ(3),
    "apiReadyAt" TIMESTAMPTZ(3),
    "method" VARCHAR(40),
    "dueBills" INTEGER,
    "paidBills" INTEGER,
    "verificationError" VARCHAR(500),
    "paidAt" TIMESTAMPTZ(3),
    "amount" DECIMAL(14,2) NOT NULL,
    "apiTotalCollected" DECIMAL(14,2),
    "totalCollectedOverride" DECIMAL(14,2),
    "apiTotalReceived" DECIMAL(14,2),
    "totalReceivedOverride" DECIMAL(14,2),
    "totalOrderCount" INTEGER,
    "matchedOrderCount" INTEGER,
    "removedOrderCount" INTEGER,
    "unmatchedOrderCount" INTEGER,
    "unmatchedRows" JSONB,
    "deliveryCharge" DECIMAL(14,2),
    "codCharge" DECIMAL(14,2),
    "otherCharge" DECIMAL(14,2),
    "returnCharge" DECIMAL(14,2),
    "unallocatedAmount" DECIMAL(14,2),
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "rawPayload" JSONB,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CourierPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderPaymentAssociation" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "courierPaymentId" TEXT,
    "activeOrderId" VARCHAR(191),
    "amount" DECIMAL(14,2) NOT NULL,
    "matchedBy" VARCHAR(20) NOT NULL DEFAULT 'MANUAL',
    "courierReference" VARCHAR(80),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isIncluded" BOOLEAN NOT NULL DEFAULT true,
    "inclusionChangedAt" TIMESTAMPTZ(3),
    "inclusionReason" VARCHAR(500),
    "inclusionActorId" TEXT,
    "inclusionActorName" VARCHAR(150),
    "suppressAutomaticMatch" BOOLEAN NOT NULL DEFAULT false,
    "replacedAt" TIMESTAMPTZ(3),
    "replacedReason" VARCHAR(500),
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderPaymentAssociation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderCollectable" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "computedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderCollectable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "type" "ExpenseType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "storeId" TEXT NOT NULL,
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

-- CreateTable
CREATE TABLE "AccountingBatch" (
    "id" TEXT NOT NULL,
    "reference" VARCHAR(30) NOT NULL,
    "accountingPeriod" VARCHAR(7) NOT NULL,
    "accountingStatus" "AccountingStatus" NOT NULL DEFAULT 'NOT_ACCOUNTED',
    "storeId" TEXT NOT NULL,
    "totalPaymentBatchProfitLoss" DECIMAL(14,2) NOT NULL DEFAULT 0,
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

-- CreateTable
CREATE TABLE "OrderCacheOutbox" (
    "orderId" TEXT NOT NULL,
    "generation" BIGINT NOT NULL DEFAULT 0,
    "processedGeneration" BIGINT NOT NULL DEFAULT 0,
    "isPending" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "leaseToken" VARCHAR(60),
    "leaseUntil" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(500),
    "indexRefs" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderCacheOutbox_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "ActivityLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" VARCHAR(150),
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "module" VARCHAR(40) NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "entityType" VARCHAR(40) NOT NULL,
    "entityId" VARCHAR(60),
    "entityRef" VARCHAR(80),
    "reason" VARCHAR(500),
    "beforeData" JSONB,
    "afterData" JSONB,
    "storeId" TEXT,
    "ipAddress" VARCHAR(60),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "storeId" TEXT,
    "orderId" TEXT,
    "severity" "NotificationSeverity" NOT NULL DEFAULT 'INFO',
    "title" VARCHAR(200) NOT NULL,
    "body" VARCHAR(1000),
    "link" VARCHAR(300),
    "code" VARCHAR(80),
    "requiredPermission" VARCHAR(100),
    "entityType" VARCHAR(40),
    "entityId" VARCHAR(60),
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMPTZ(3),
    "resolvedAt" TIMESTAMPTZ(3),
    "isResolved" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "id" TEXT NOT NULL,
    "key" VARCHAR(120) NOT NULL,
    "scope" VARCHAR(60) NOT NULL,
    "resultRef" VARCHAR(60),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportExport" (
    "id" TEXT NOT NULL,
    "token" VARCHAR(60) NOT NULL,
    "userId" TEXT NOT NULL,
    "userName" VARCHAR(150),
    "reportSlug" VARCHAR(60) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "format" VARCHAR(10) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
    "rangeFrom" VARCHAR(10) NOT NULL,
    "rangeTo" VARCHAR(10) NOT NULL,
    "query" VARCHAR(1000),
    "rowCount" INTEGER,
    "byteSize" INTEGER,
    "error" VARCHAR(500),
    "fileName" VARCHAR(200),
    "content" BYTEA,
    "downloadCount" INTEGER NOT NULL DEFAULT 0,
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ReportExport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentSequence" (
    "id" VARCHAR(30) NOT NULL,
    "current" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DocumentSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationAccount" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "platform" "CommunicationPlatform" NOT NULL,
    "externalAccountId" VARCHAR(64) NOT NULL,
    "displayName" VARCHAR(200) NOT NULL,
    "facebookPageId" VARCHAR(64),
    "instagramAccountId" VARCHAR(64),
    "wabaId" VARCHAR(64),
    "phoneNumberId" VARCHAR(64),
    "metaBusinessId" VARCHAR(64),
    "encryptedAccessToken" VARCHAR(4000),
    "tokenExpiresAt" TIMESTAMPTZ(3),
    "tokenStatus" VARCHAR(40),
    "connectionStatus" "CommunicationAccountStatus" NOT NULL DEFAULT 'CONNECTED',
    "lastVerifiedAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(500),
    "webhookStatus" VARCHAR(40),
    "webhookLastError" VARCHAR(500),
    "webhookVerifiedAt" TIMESTAMPTZ(3),
    "metadata" JSONB,
    "removedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationIdentity" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "externalUserId" VARCHAR(64) NOT NULL,
    "customerId" TEXT,
    "displayName" VARCHAR(200),
    "username" VARCHAR(120),
    "profileLookupStatus" "CommunicationProfileLookupStatus" NOT NULL DEFAULT 'NOT_ATTEMPTED',
    "profileLookupAttemptedAt" TIMESTAMPTZ(3),
    "profileLookupError" VARCHAR(300),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationConversation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "identityId" TEXT NOT NULL,
    "externalConversationId" VARCHAR(128),
    "metaInboxSelectedItemId" VARCHAR(64),
    "verifiedInboxUrl" VARCHAR(1000),
    "orderId" TEXT,
    "lastMessageAt" TIMESTAMPTZ(3),
    "lastMessagePreview" VARCHAR(300),
    "lastInboundAt" TIMESTAMPTZ(3),
    "syncCursor" VARCHAR(500),
    "syncedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "externalMessageId" VARCHAR(128) NOT NULL,
    "direction" "CommunicationDirection" NOT NULL,
    "senderExternalId" VARCHAR(64) NOT NULL,
    "recipientExternalId" VARCHAR(64) NOT NULL,
    "messageType" VARCHAR(30) NOT NULL DEFAULT 'text',
    "text" VARCHAR(4000),
    "sentAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "CommunicationMessageStatus" NOT NULL DEFAULT 'RECEIVED',
    "requestId" VARCHAR(64),
    "sentByUserId" VARCHAR(64),
    "sentByName" VARCHAR(150),
    "failureCode" VARCHAR(60),
    "failureMessage" VARCHAR(500),
    "templateName" VARCHAR(200),
    "templateLanguageCode" VARCHAR(20),
    "retriedFromMessageId" VARCHAR(64),
    "replyToMessageId" VARCHAR(64),
    "replyToExternalId" VARCHAR(128),
    "replyToSenderName" VARCHAR(150),
    "replyToPreviewText" VARCHAR(300),
    "replyToMessageType" VARCHAR(30),
    "deliveredAt" TIMESTAMPTZ(3),
    "readAt" TIMESTAMPTZ(3),
    "orderReference" VARCHAR(60),
    "isSystemReference" BOOLEAN NOT NULL DEFAULT false,
    "orderId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationPendingStatus" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "externalMessageId" VARCHAR(128) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "failureCode" VARCHAR(60),
    "failureMessage" VARCHAR(500),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationPendingStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationReadState" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" VARCHAR(64) NOT NULL,
    "lastReadAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationReadState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationAttachment" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "externalAttachmentId" VARCHAR(128),
    "type" VARCHAR(40) NOT NULL,
    "url" VARCHAR(2000),
    "storageKey" VARCHAR(500),
    "mimeType" VARCHAR(120),
    "filename" VARCHAR(255),
    "sizeBytes" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaFolder" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "parentId" TEXT,
    "path" VARCHAR(1000) NOT NULL,
    "createdById" VARCHAR(64),
    "updatedById" VARCHAR(64),
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MediaFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "folderId" TEXT,
    "originalFilename" VARCHAR(300) NOT NULL,
    "filename" VARCHAR(300) NOT NULL,
    "storageKey" VARCHAR(1000) NOT NULL,
    "extension" VARCHAR(20) NOT NULL,
    "mimeType" VARCHAR(150) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "checksum" VARCHAR(64) NOT NULL,
    "altText" VARCHAR(500),
    "storageProvider" "MediaStorageProvider" NOT NULL DEFAULT 'LOCAL',
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" VARCHAR(64),
    "createdById" VARCHAR(64),
    "updatedById" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaReference" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "sourceType" VARCHAR(60) NOT NULL,
    "sourceId" VARCHAR(100) NOT NULL,
    "fieldName" VARCHAR(80) NOT NULL,
    "url" VARCHAR(1000) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaReference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaAlias" (
    "id" TEXT NOT NULL,
    "legacyKey" VARCHAR(1000) NOT NULL,
    "assetId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAlias_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE INDEX "User_globalRoleId_idx" ON "User"("globalRoleId");

-- CreateIndex
CREATE INDEX "User_isActive_idx" ON "User"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Session_token_key" ON "Session"("token");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE INDEX "Verification_identifier_idx" ON "Verification"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "Role_name_key" ON "Role"("name");

-- CreateIndex
CREATE INDEX "Role_scope_idx" ON "Role"("scope");

-- CreateIndex
CREATE UNIQUE INDEX "Permission_key_key" ON "Permission"("key");

-- CreateIndex
CREATE INDEX "RolePermission_permissionId_idx" ON "RolePermission"("permissionId");

-- CreateIndex
CREATE UNIQUE INDEX "RolePermission_roleId_permissionId_key" ON "RolePermission"("roleId", "permissionId");

-- CreateIndex
CREATE INDEX "RoleDependencyChoice_roleId_idx" ON "RoleDependencyChoice"("roleId");

-- CreateIndex
CREATE UNIQUE INDEX "RoleDependencyChoice_roleId_permissionKey_key" ON "RoleDependencyChoice"("roleId", "permissionKey");

-- CreateIndex
CREATE INDEX "UserStoreRole_storeId_idx" ON "UserStoreRole"("storeId");

-- CreateIndex
CREATE INDEX "UserStoreRole_roleId_idx" ON "UserStoreRole"("roleId");

-- CreateIndex
CREATE UNIQUE INDEX "UserStoreRole_userId_storeId_key" ON "UserStoreRole"("userId", "storeId");

-- CreateIndex
CREATE UNIQUE INDEX "Store_code_key" ON "Store"("code");

-- CreateIndex
CREATE INDEX "Store_deletedAt_idx" ON "Store"("deletedAt");

-- CreateIndex
CREATE INDEX "StoreDeliveryChargeGroup_storeId_idx" ON "StoreDeliveryChargeGroup"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "StoreDeliveryChargeGroup_storeId_priority_key" ON "StoreDeliveryChargeGroup"("storeId", "priority");

-- CreateIndex
CREATE INDEX "StoreDeliveryChargeDistrict_groupId_idx" ON "StoreDeliveryChargeDistrict"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "StoreDeliveryChargeDistrict_storeId_districtKey_key" ON "StoreDeliveryChargeDistrict"("storeId", "districtKey");

-- CreateIndex
CREATE INDEX "StorePrintDocumentSetting_documentType_idx" ON "StorePrintDocumentSetting"("documentType");

-- CreateIndex
CREATE UNIQUE INDEX "StorePrintDocumentSetting_storeId_documentType_key" ON "StorePrintDocumentSetting"("storeId", "documentType");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_userId_key" ON "Employee"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceSite_slug_key" ON "EcommerceSite"("slug");

-- CreateIndex
CREATE INDEX "EcommerceSite_isActive_idx" ON "EcommerceSite"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceSiteConfig_feedTokenHash_key" ON "EcommerceSiteConfig"("feedTokenHash");

-- CreateIndex
CREATE INDEX "EcommerceSiteConfig_orderStoreId_idx" ON "EcommerceSiteConfig"("orderStoreId");

-- CreateIndex
CREATE INDEX "EcommerceSiteStore_storeId_idx" ON "EcommerceSiteStore"("storeId");

-- CreateIndex
CREATE INDEX "EcommerceSiteProduct_productId_isPublished_idx" ON "EcommerceSiteProduct"("productId", "isPublished");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceApiCredential_keyPrefix_key" ON "EcommerceApiCredential"("keyPrefix");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceApiCredential_secretHash_key" ON "EcommerceApiCredential"("secretHash");

-- CreateIndex
CREATE INDEX "EcommerceApiCredential_siteId_revokedAt_idx" ON "EcommerceApiCredential"("siteId", "revokedAt");

-- CreateIndex
CREATE INDEX "EcommerceApiCredential_siteId_isTest_createdById_idx" ON "EcommerceApiCredential"("siteId", "isTest", "createdById");

-- CreateIndex
CREATE INDEX "EcommerceCustomerAccount_siteId_isActive_idx" ON "EcommerceCustomerAccount"("siteId", "isActive");

-- CreateIndex
CREATE INDEX "EcommerceCustomerAccount_customerId_idx" ON "EcommerceCustomerAccount"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceCustomerAccount_siteId_customerId_key" ON "EcommerceCustomerAccount"("siteId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceCustomerAccount_siteId_email_key" ON "EcommerceCustomerAccount"("siteId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceCustomerAccount_siteId_phone_key" ON "EcommerceCustomerAccount"("siteId", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceCustomerAccount_id_siteId_key" ON "EcommerceCustomerAccount"("id", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceCustomerSession_tokenHash_key" ON "EcommerceCustomerSession"("tokenHash");

-- CreateIndex
CREATE INDEX "EcommerceCustomerSession_siteId_accountId_expiresAt_idx" ON "EcommerceCustomerSession"("siteId", "accountId", "expiresAt");

-- CreateIndex
CREATE INDEX "EcommerceCustomerSession_accountId_idx" ON "EcommerceCustomerSession"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceOrder_orderId_key" ON "EcommerceOrder"("orderId");

-- CreateIndex
CREATE INDEX "EcommerceOrder_siteId_customerAccountId_createdAt_idx" ON "EcommerceOrder"("siteId", "customerAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "EcommerceOrder_siteId_isTest_createdAt_idx" ON "EcommerceOrder"("siteId", "isTest", "createdAt");

-- CreateIndex
CREATE INDEX "EcommerceOrder_siteId_paymentStatus_createdAt_idx" ON "EcommerceOrder"("siteId", "paymentStatus", "createdAt");

-- CreateIndex
CREATE INDEX "EcommerceOrder_customerAccountId_idx" ON "EcommerceOrder"("customerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceOrder_siteId_externalOrderId_key" ON "EcommerceOrder"("siteId", "externalOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceOrder_orderId_siteId_key" ON "EcommerceOrder"("orderId", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceIdempotencyRecord_orderId_key" ON "EcommerceIdempotencyRecord"("orderId");

-- CreateIndex
CREATE INDEX "EcommerceIdempotencyRecord_siteId_createdAt_idx" ON "EcommerceIdempotencyRecord"("siteId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceTrackingLog_sourceId_key" ON "EcommerceTrackingLog"("sourceId");

-- CreateIndex
CREATE INDEX "EcommerceTrackingLog_siteId_status_nextAttemptAt_idx" ON "EcommerceTrackingLog"("siteId", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EcommerceTrackingLog_status_leaseExpiresAt_idx" ON "EcommerceTrackingLog"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "EcommerceTrackingLog_orderId_createdAt_idx" ON "EcommerceTrackingLog"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "EcommerceTrackingEvent_siteId_status_nextAttemptAt_idx" ON "EcommerceTrackingEvent"("siteId", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EcommerceTrackingEvent_platform_status_nextAttemptAt_idx" ON "EcommerceTrackingEvent"("platform", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EcommerceTrackingEvent_orderId_createdAt_idx" ON "EcommerceTrackingEvent"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceTrackingEvent_siteId_platform_eventName_eventId_key" ON "EcommerceTrackingEvent"("siteId", "platform", "eventName", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceCart_tokenHash_key" ON "EcommerceCart"("tokenHash");

-- CreateIndex
CREATE INDEX "EcommerceCart_siteId_customerAccountId_expiresAt_idx" ON "EcommerceCart"("siteId", "customerAccountId", "expiresAt");

-- CreateIndex
CREATE INDEX "EcommerceCart_customerAccountId_idx" ON "EcommerceCart"("customerAccountId");

-- CreateIndex
CREATE INDEX "EcommerceCoupon_siteId_isActive_expiresAt_idx" ON "EcommerceCoupon"("siteId", "isActive", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceCoupon_siteId_code_key" ON "EcommerceCoupon"("siteId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePayment_merchantInvoiceNumber_key" ON "EcommercePayment"("merchantInvoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePayment_providerPaymentId_key" ON "EcommercePayment"("providerPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePayment_providerTransactionId_key" ON "EcommercePayment"("providerTransactionId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePayment_callbackStateHash_key" ON "EcommercePayment"("callbackStateHash");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePayment_statusTokenHash_key" ON "EcommercePayment"("statusTokenHash");

-- CreateIndex
CREATE INDEX "EcommercePayment_siteId_status_expiresAt_idx" ON "EcommercePayment"("siteId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "EcommercePayment_orderId_createdAt_idx" ON "EcommercePayment"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePayment_siteId_orderId_key" ON "EcommercePayment"("siteId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceAnalyticsConfig_publicTokenHash_key" ON "EcommerceAnalyticsConfig"("publicTokenHash");

-- CreateIndex
CREATE INDEX "EcommerceVisitorSession_siteId_expiresAt_idx" ON "EcommerceVisitorSession"("siteId", "expiresAt");

-- CreateIndex
CREATE INDEX "EcommerceVisitorSession_siteId_firstSeenAt_idx" ON "EcommerceVisitorSession"("siteId", "firstSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceVisitorSession_siteId_sessionHash_key" ON "EcommerceVisitorSession"("siteId", "sessionHash");

-- CreateIndex
CREATE INDEX "EcommercePage_siteId_isPublished_idx" ON "EcommercePage"("siteId", "isPublished");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePage_siteId_slug_key" ON "EcommercePage"("siteId", "slug");

-- CreateIndex
CREATE INDEX "EcommerceBanner_siteId_placement_isActive_sortOrder_idx" ON "EcommerceBanner"("siteId", "placement", "isActive", "sortOrder");

-- CreateIndex
CREATE INDEX "EcommerceProductReview_siteId_productId_status_idx" ON "EcommerceProductReview"("siteId", "productId", "status");

-- CreateIndex
CREATE INDEX "EcommerceProductReview_siteId_status_createdAt_idx" ON "EcommerceProductReview"("siteId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "EcommerceProductReview_customerAccountId_idx" ON "EcommerceProductReview"("customerAccountId");

-- CreateIndex
CREATE INDEX "EcommerceProductReview_orderId_idx" ON "EcommerceProductReview"("orderId");

-- CreateIndex
CREATE INDEX "EcommerceProductReview_productId_idx" ON "EcommerceProductReview"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceProductReview_siteId_productId_customerAccountId_key" ON "EcommerceProductReview"("siteId", "productId", "customerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceWishlist_guestTokenHash_key" ON "EcommerceWishlist"("guestTokenHash");

-- CreateIndex
CREATE INDEX "EcommerceWishlist_siteId_expiresAt_idx" ON "EcommerceWishlist"("siteId", "expiresAt");

-- CreateIndex
CREATE INDEX "EcommerceWishlist_customerAccountId_idx" ON "EcommerceWishlist"("customerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceWishlist_siteId_customerAccountId_key" ON "EcommerceWishlist"("siteId", "customerAccountId");

-- CreateIndex
CREATE INDEX "EcommerceWishlistItem_productId_idx" ON "EcommerceWishlistItem"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommerceWishlistItem_wishlistId_productId_key" ON "EcommerceWishlistItem"("wishlistId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePasswordResetToken_tokenHash_key" ON "EcommercePasswordResetToken"("tokenHash");

-- CreateIndex
CREATE INDEX "EcommercePasswordResetToken_siteId_accountId_expiresAt_idx" ON "EcommercePasswordResetToken"("siteId", "accountId", "expiresAt");

-- CreateIndex
CREATE INDEX "EcommercePasswordResetToken_accountId_idx" ON "EcommercePasswordResetToken"("accountId");

-- CreateIndex
CREATE INDEX "EcommerceRateLimitCounter_windowStart_idx" ON "EcommerceRateLimitCounter"("windowStart");

-- CreateIndex
CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

-- CreateIndex
CREATE INDEX "Category_parentId_idx" ON "Category"("parentId");

-- CreateIndex
CREATE INDEX "CategoryAttribute_categoryId_position_idx" ON "CategoryAttribute"("categoryId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryAttribute_categoryId_name_key" ON "CategoryAttribute"("categoryId", "name");

-- CreateIndex
CREATE INDEX "CategoryAttributeOption_categoryAttributeId_idx" ON "CategoryAttributeOption"("categoryAttributeId");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryAttributeOption_categoryAttributeId_value_key" ON "CategoryAttributeOption"("categoryAttributeId", "value");

-- CreateIndex
CREATE INDEX "ProductCategoryAttribute_categoryAttributeId_value_idx" ON "ProductCategoryAttribute"("categoryAttributeId", "value");

-- CreateIndex
CREATE INDEX "ProductCategoryAttribute_optionId_idx" ON "ProductCategoryAttribute"("optionId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCategoryAttribute_productId_categoryAttributeId_key" ON "ProductCategoryAttribute"("productId", "categoryAttributeId");

-- CreateIndex
CREATE UNIQUE INDEX "CategorySizeGuide_categoryId_key" ON "CategorySizeGuide"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "Brand_name_key" ON "Brand"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Brand_slug_key" ON "Brand"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Attribute_slug_key" ON "Attribute"("slug");

-- CreateIndex
CREATE INDEX "AttributeValue_attributeId_idx" ON "AttributeValue"("attributeId");

-- CreateIndex
CREATE UNIQUE INDEX "AttributeValue_attributeId_value_key" ON "AttributeValue"("attributeId", "value");

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Product_baseSku_key" ON "Product"("baseSku");

-- CreateIndex
CREATE INDEX "Product_categoryId_idx" ON "Product"("categoryId");

-- CreateIndex
CREATE INDEX "Product_brandId_idx" ON "Product"("brandId");

-- CreateIndex
CREATE INDEX "Product_status_idx" ON "Product"("status");

-- CreateIndex
CREATE INDEX "Product_productType_idx" ON "Product"("productType");

-- CreateIndex
CREATE INDEX "Product_title_idx" ON "Product"("title");

-- CreateIndex
CREATE INDEX "ProductSpecification_productId_idx" ON "ProductSpecification"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductSpecification_productId_label_key" ON "ProductSpecification"("productId", "label");

-- CreateIndex
CREATE INDEX "ProductTag_productId_idx" ON "ProductTag"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductTag_productId_label_key" ON "ProductTag"("productId", "label");

-- CreateIndex
CREATE INDEX "ProductImage_productId_idx" ON "ProductImage"("productId");

-- CreateIndex
CREATE INDEX "ProductAttribute_productId_imagePriority_idx" ON "ProductAttribute"("productId", "imagePriority");

-- CreateIndex
CREATE INDEX "ProductAttribute_attributeId_idx" ON "ProductAttribute"("attributeId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductAttribute_productId_attributeId_key" ON "ProductAttribute"("productId", "attributeId");

-- CreateIndex
CREATE INDEX "ProductAttributeValue_attributeValueId_idx" ON "ProductAttributeValue"("attributeValueId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductAttributeValue_productAttributeId_attributeValueId_key" ON "ProductAttributeValue"("productAttributeId", "attributeValueId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_barcode_key" ON "ProductVariant"("barcode");

-- CreateIndex
CREATE INDEX "ProductVariant_productId_idx" ON "ProductVariant"("productId");

-- CreateIndex
CREATE INDEX "ProductVariant_isActive_idx" ON "ProductVariant"("isActive");

-- CreateIndex
CREATE INDEX "ProductVariantAttribute_attributeValueId_idx" ON "ProductVariantAttribute"("attributeValueId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariantAttribute_variantId_attributeId_key" ON "ProductVariantAttribute"("variantId", "attributeId");

-- CreateIndex
CREATE UNIQUE INDEX "StockItem_sku_key" ON "StockItem"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "StockItem_barcode_key" ON "StockItem"("barcode");

-- CreateIndex
CREATE UNIQUE INDEX "StockItem_variantId_key" ON "StockItem"("variantId");

-- CreateIndex
CREATE INDEX "StockItem_productId_idx" ON "StockItem"("productId");

-- CreateIndex
CREATE INDEX "StockItem_isActive_idx" ON "StockItem"("isActive");

-- CreateIndex
CREATE INDEX "InventoryBalance_bucket_storeId_idx" ON "InventoryBalance"("bucket", "storeId");

-- CreateIndex
CREATE INDEX "InventoryBalance_storeId_idx" ON "InventoryBalance"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "balance_variant_bucket_store" ON "InventoryBalance"("stockItemId", "bucket", "storeId");

-- CreateIndex
CREATE INDEX "InventoryRack_storeId_idx" ON "InventoryRack"("storeId");

-- CreateIndex
CREATE INDEX "InventoryRack_updatedById_idx" ON "InventoryRack"("updatedById");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_rack_store_number" ON "InventoryRack"("storeId", "number");

-- CreateIndex
CREATE INDEX "RackStock_stockItemId_idx" ON "RackStock"("stockItemId");

-- CreateIndex
CREATE UNIQUE INDEX "rack_stock_rack_item" ON "RackStock"("rackId", "stockItemId");

-- CreateIndex
CREATE INDEX "RackPending_stockItemId_idx" ON "RackPending"("stockItemId");

-- CreateIndex
CREATE UNIQUE INDEX "rack_pending_store_item" ON "RackPending"("storeId", "stockItemId");

-- CreateIndex
CREATE INDEX "ReadyParcelBatch_storeId_status_createdAt_idx" ON "ReadyParcelBatch"("storeId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ReadyParcelBatch_status_completedAt_idx" ON "ReadyParcelBatch"("status", "completedAt");

-- CreateIndex
CREATE INDEX "ReadyParcelBatchOrder_orderId_batchId_idx" ON "ReadyParcelBatchOrder"("orderId", "batchId");

-- CreateIndex
CREATE INDEX "ReadyParcelBatchOrder_batchId_decision_idx" ON "ReadyParcelBatchOrder"("batchId", "decision");

-- CreateIndex
CREATE UNIQUE INDEX "ready_parcel_batch_sequence" ON "ReadyParcelBatchOrder"("batchId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "ready_parcel_batch_order" ON "ReadyParcelBatchOrder"("batchId", "orderId");

-- CreateIndex
CREATE INDEX "ReadyParcelBatchEvent_batchId_createdAt_idx" ON "ReadyParcelBatchEvent"("batchId", "createdAt");

-- CreateIndex
CREATE INDEX "ReadyParcelBatchEvent_eventType_createdAt_idx" ON "ReadyParcelBatchEvent"("eventType", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryMovement_idempotencyKey_key" ON "InventoryMovement"("idempotencyKey");

-- CreateIndex
CREATE INDEX "InventoryMovement_stockItemId_createdAt_idx" ON "InventoryMovement"("stockItemId", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_movementType_createdAt_idx" ON "InventoryMovement"("movementType", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_referenceType_referenceId_idx" ON "InventoryMovement"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "InventoryMovement_operationId_idx" ON "InventoryMovement"("operationId");

-- CreateIndex
CREATE INDEX "InventoryMovement_orderLineId_idx" ON "InventoryMovement"("orderLineId");

-- CreateIndex
CREATE INDEX "InventoryMovement_purchaseLineId_idx" ON "InventoryMovement"("purchaseLineId");

-- CreateIndex
CREATE INDEX "InventoryMovement_receiptLineId_idx" ON "InventoryMovement"("receiptLineId");

-- CreateIndex
CREATE INDEX "InventoryMovement_reversesMovementId_idx" ON "InventoryMovement"("reversesMovementId");

-- CreateIndex
CREATE INDEX "InventoryMovement_adjustmentLineId_idx" ON "InventoryMovement"("adjustmentLineId");

-- CreateIndex
CREATE INDEX "InventoryMovement_transferLineId_idx" ON "InventoryMovement"("transferLineId");

-- CreateIndex
CREATE INDEX "InventoryMovement_sourceStoreId_createdAt_idx" ON "InventoryMovement"("sourceStoreId", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_destinationStoreId_createdAt_idx" ON "InventoryMovement"("destinationStoreId", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_createdAt_idx" ON "InventoryMovement"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryAdjustment_code_key" ON "InventoryAdjustment"("code");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryAdjustment_reversesAdjustmentId_key" ON "InventoryAdjustment"("reversesAdjustmentId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryAdjustment_idempotencyKey_key" ON "InventoryAdjustment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "InventoryAdjustment_storeId_status_idx" ON "InventoryAdjustment"("storeId", "status");

-- CreateIndex
CREATE INDEX "InventoryAdjustment_createdAt_idx" ON "InventoryAdjustment"("createdAt");

-- CreateIndex
CREATE INDEX "InventoryAdjustmentLine_adjustmentId_idx" ON "InventoryAdjustmentLine"("adjustmentId");

-- CreateIndex
CREATE INDEX "InventoryAdjustmentLine_stockItemId_idx" ON "InventoryAdjustmentLine"("stockItemId");

-- CreateIndex
CREATE UNIQUE INDEX "Transfer_code_key" ON "Transfer"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Transfer_idempotencyKey_key" ON "Transfer"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Transfer_fromStoreId_status_idx" ON "Transfer"("fromStoreId", "status");

-- CreateIndex
CREATE INDEX "Transfer_toStoreId_status_idx" ON "Transfer"("toStoreId", "status");

-- CreateIndex
CREATE INDEX "Transfer_createdAt_idx" ON "Transfer"("createdAt");

-- CreateIndex
CREATE INDEX "TransferLine_transferId_idx" ON "TransferLine"("transferId");

-- CreateIndex
CREATE INDEX "TransferLine_stockItemId_idx" ON "TransferLine"("stockItemId");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_code_key" ON "Supplier"("code");

-- CreateIndex
CREATE INDEX "Supplier_isActive_idx" ON "Supplier"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_name_key" ON "Supplier"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Purchase_code_key" ON "Purchase"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Purchase_idempotencyKey_key" ON "Purchase"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Purchase_storeId_status_idx" ON "Purchase"("storeId", "status");

-- CreateIndex
CREATE INDEX "Purchase_status_idx" ON "Purchase"("status");

-- CreateIndex
CREATE INDEX "Purchase_purchaseDate_idx" ON "Purchase"("purchaseDate");

-- CreateIndex
CREATE INDEX "Purchase_vendorId_idx" ON "Purchase"("vendorId");

-- CreateIndex
CREATE INDEX "PurchaseLine_purchaseId_idx" ON "PurchaseLine"("purchaseId");

-- CreateIndex
CREATE INDEX "PurchaseLine_stockItemId_idx" ON "PurchaseLine"("stockItemId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseReceipt_code_key" ON "PurchaseReceipt"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseReceipt_idempotencyKey_key" ON "PurchaseReceipt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PurchaseReceipt_purchaseId_deletedAt_idx" ON "PurchaseReceipt"("purchaseId", "deletedAt");

-- CreateIndex
CREATE INDEX "PurchaseReceipt_storeId_receivedAt_idx" ON "PurchaseReceipt"("storeId", "receivedAt");

-- CreateIndex
CREATE INDEX "PurchaseReceiptLine_receiptId_deletedAt_idx" ON "PurchaseReceiptLine"("receiptId", "deletedAt");

-- CreateIndex
CREATE INDEX "PurchaseReceiptLine_purchaseLineId_idx" ON "PurchaseReceiptLine"("purchaseLineId");

-- CreateIndex
CREATE INDEX "PurchaseReceiptLine_stockItemId_idx" ON "PurchaseReceiptLine"("stockItemId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseReceiptLine_receiptId_purchaseLineId_key" ON "PurchaseReceiptLine"("receiptId", "purchaseLineId");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_code_key" ON "Customer"("code");

-- CreateIndex
CREATE INDEX "Customer_primaryPhone_idx" ON "Customer"("primaryPhone");

-- CreateIndex
CREATE INDEX "Customer_altPhone_idx" ON "Customer"("altPhone");

-- CreateIndex
CREATE INDEX "Customer_name_idx" ON "Customer"("name");

-- CreateIndex
CREATE INDEX "Customer_status_idx" ON "Customer"("status");

-- CreateIndex
CREATE INDEX "CustomerAddress_customerId_idx" ON "CustomerAddress"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_code_key" ON "Order"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Order_idempotencyKey_key" ON "Order"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Order_storeId_status_idx" ON "Order"("storeId", "status");

-- CreateIndex
CREATE INDEX "Order_status_idx" ON "Order"("status");

-- CreateIndex
CREATE INDEX "Order_channel_idx" ON "Order"("channel");

-- CreateIndex
CREATE INDEX "Order_courierStatus_idx" ON "Order"("courierStatus");

-- CreateIndex
CREATE INDEX "Order_settlementStatus_idx" ON "Order"("settlementStatus");

-- CreateIndex
CREATE INDEX "Order_customerPhone_idx" ON "Order"("customerPhone");

-- CreateIndex
CREATE INDEX "Order_customerAltPhone_idx" ON "Order"("customerAltPhone");

-- CreateIndex
CREATE INDEX "Order_orderDate_idx" ON "Order"("orderDate");

-- CreateIndex
CREATE INDEX "Order_status_holdUntil_idx" ON "Order"("status", "holdUntil");

-- CreateIndex
CREATE INDEX "Order_createdAt_idx" ON "Order"("createdAt");

-- CreateIndex
CREATE INDEX "Order_customerId_idx" ON "Order"("customerId");

-- CreateIndex
CREATE INDEX "Order_originalOrderId_idx" ON "Order"("originalOrderId");

-- CreateIndex
CREATE INDEX "Order_readyParcelRackOutBatchId_idx" ON "Order"("readyParcelRackOutBatchId");

-- CreateIndex
CREATE INDEX "OrderLabel_orderId_createdAt_idx" ON "OrderLabel"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderLabel_orderId_normalizedText_key" ON "OrderLabel"("orderId", "normalizedText");

-- CreateIndex
CREATE INDEX "OrderLine_orderId_idx" ON "OrderLine"("orderId");

-- CreateIndex
CREATE INDEX "OrderLine_stockItemId_idx" ON "OrderLine"("stockItemId");

-- CreateIndex
CREATE INDEX "OrderLine_status_idx" ON "OrderLine"("status");

-- CreateIndex
CREATE INDEX "OrderLine_sourceOrderLineId_idx" ON "OrderLine"("sourceOrderLineId");

-- CreateIndex
CREATE INDEX "OrderStatusHistory_orderId_createdAt_idx" ON "OrderStatusHistory"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderStatusHistory_orderId_orderLineId_createdAt_idx" ON "OrderStatusHistory"("orderId", "orderLineId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderDeliveryLog_orderId_idx" ON "OrderDeliveryLog"("orderId");

-- CreateIndex
CREATE INDEX "OrderDeliveryLog_courierEventId_idx" ON "OrderDeliveryLog"("courierEventId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnEntry_code_key" ON "ReturnEntry"("code");

-- CreateIndex
CREATE INDEX "ReturnEntry_orderId_idx" ON "ReturnEntry"("orderId");

-- CreateIndex
CREATE INDEX "ReturnEntry_orderLineId_idx" ON "ReturnEntry"("orderLineId");

-- CreateIndex
CREATE INDEX "ExchangeLink_originalOrderId_idx" ON "ExchangeLink"("originalOrderId");

-- CreateIndex
CREATE INDEX "ExchangeLink_originalLineId_idx" ON "ExchangeLink"("originalLineId");

-- CreateIndex
CREATE INDEX "ExchangeLink_exchangeOrderId_idx" ON "ExchangeLink"("exchangeOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "ExchangeLink_originalLineId_exchangeOrderId_key" ON "ExchangeLink"("originalLineId", "exchangeOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_code_key" ON "Refund"("code");

-- CreateIndex
CREATE INDEX "Refund_orderId_idx" ON "Refund"("orderId");

-- CreateIndex
CREATE INDEX "Refund_refundDate_idx" ON "Refund"("refundDate");

-- CreateIndex
CREATE INDEX "Refund_orderLineId_idx" ON "Refund"("orderLineId");

-- CreateIndex
CREATE INDEX "CourierAccount_storeId_idx" ON "CourierAccount"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "CourierAccount_storeId_provider_key" ON "CourierAccount"("storeId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "CourierConsignment_orderId_key" ON "CourierConsignment"("orderId");

-- CreateIndex
CREATE INDEX "CourierConsignment_consignmentId_idx" ON "CourierConsignment"("consignmentId");

-- CreateIndex
CREATE INDEX "CourierConsignment_trackingCode_idx" ON "CourierConsignment"("trackingCode");

-- CreateIndex
CREATE INDEX "BulkOperation_status_createdAt_idx" ON "BulkOperation"("status", "createdAt");

-- CreateIndex
CREATE INDEX "BulkOperation_initiatedById_createdAt_idx" ON "BulkOperation"("initiatedById", "createdAt");

-- CreateIndex
CREATE INDEX "BulkOperationCandidate_operationId_state_idx" ON "BulkOperationCandidate"("operationId", "state");

-- CreateIndex
CREATE INDEX "BulkOperationCandidate_orderId_idx" ON "BulkOperationCandidate"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "BulkOperationCandidate_operationId_orderId_key" ON "BulkOperationCandidate"("operationId", "orderId");

-- CreateIndex
CREATE INDEX "CourierBookingAttempt_orderId_createdAt_idx" ON "CourierBookingAttempt"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "CourierBookingAttempt_state_createdAt_idx" ON "CourierBookingAttempt"("state", "createdAt");

-- CreateIndex
CREATE INDEX "CourierEvent_orderId_idx" ON "CourierEvent"("orderId");

-- CreateIndex
CREATE INDEX "CourierEvent_receivedAt_idx" ON "CourierEvent"("receivedAt");

-- CreateIndex
CREATE INDEX "CourierEvent_provider_receivedAt_idx" ON "CourierEvent"("provider", "receivedAt");

-- CreateIndex
CREATE INDEX "CourierEvent_processed_idx" ON "CourierEvent"("processed");

-- CreateIndex
CREATE INDEX "CourierEvent_consignmentId_idx" ON "CourierEvent"("consignmentId");

-- CreateIndex
CREATE INDEX "CourierEvent_invoice_idx" ON "CourierEvent"("invoice");

-- CreateIndex
CREATE INDEX "CourierEvent_storeId_idx" ON "CourierEvent"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "CourierEvent_provider_providerEventId_key" ON "CourierEvent"("provider", "providerEventId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_provider_receivedAt_idx" ON "CourierWebhookRequest"("provider", "receivedAt");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_receivedAt_idx" ON "CourierWebhookRequest"("receivedAt");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_outcome_receivedAt_idx" ON "CourierWebhookRequest"("outcome", "receivedAt");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_courierEventId_idx" ON "CourierWebhookRequest"("courierEventId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_orderId_idx" ON "CourierWebhookRequest"("orderId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_providerEventId_idx" ON "CourierWebhookRequest"("providerEventId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_idempotencyKey_idx" ON "CourierWebhookRequest"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_consignmentId_idx" ON "CourierWebhookRequest"("consignmentId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_invoice_idx" ON "CourierWebhookRequest"("invoice");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_courierAccountId_idx" ON "CourierWebhookRequest"("courierAccountId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_storeId_idx" ON "CourierWebhookRequest"("storeId");

-- CreateIndex
CREATE INDEX "CourierPayment_storeId_idx" ON "CourierPayment"("storeId");

-- CreateIndex
CREATE INDEX "CourierPayment_courierAccountId_idx" ON "CourierPayment"("courierAccountId");

-- CreateIndex
CREATE INDEX "CourierPayment_paidAt_idx" ON "CourierPayment"("paidAt");

-- CreateIndex
CREATE INDEX "CourierPayment_status_idx" ON "CourierPayment"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CourierPayment_storeId_provider_paymentId_key" ON "CourierPayment"("storeId", "provider", "paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderPaymentAssociation_activeOrderId_key" ON "OrderPaymentAssociation"("activeOrderId");

-- CreateIndex
CREATE INDEX "OrderPaymentAssociation_orderId_isActive_idx" ON "OrderPaymentAssociation"("orderId", "isActive");

-- CreateIndex
CREATE INDEX "OrderPaymentAssociation_courierPaymentId_idx" ON "OrderPaymentAssociation"("courierPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderCollectable_orderId_key" ON "OrderCollectable"("orderId");

-- CreateIndex
CREATE INDEX "OrderCollection_orderId_idx" ON "OrderCollection"("orderId");

-- CreateIndex
CREATE INDEX "OrderCollection_collectedAt_idx" ON "OrderCollection"("collectedAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderCollection_orderId_source_sourceKey_key" ON "OrderCollection"("orderId", "source", "sourceKey");

-- CreateIndex
CREATE INDEX "OrderCharge_orderId_idx" ON "OrderCharge"("orderId");

-- CreateIndex
CREATE INDEX "OrderCharge_chargedAt_idx" ON "OrderCharge"("chargedAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderCharge_orderId_chargeType_sourceKey_key" ON "OrderCharge"("orderId", "chargeType", "sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentBatch_reference_key" ON "PaymentBatch"("reference");

-- CreateIndex
CREATE INDEX "PaymentBatch_storeId_createdAt_idx" ON "PaymentBatch"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentBatch_accountingBatchId_idx" ON "PaymentBatch"("accountingBatchId");

-- CreateIndex
CREATE INDEX "PaymentBatch_accountingBatchId_isResolved_idx" ON "PaymentBatch"("accountingBatchId", "isResolved");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentBatchOrder_orderId_key" ON "PaymentBatchOrder"("orderId");

-- CreateIndex
CREATE INDEX "PaymentBatchOrder_paymentBatchId_idx" ON "PaymentBatchOrder"("paymentBatchId");

-- CreateIndex
CREATE INDEX "Expense_accountingStatus_accountingBatchId_idx" ON "Expense"("accountingStatus", "accountingBatchId");

-- CreateIndex
CREATE INDEX "Expense_createdAt_idx" ON "Expense"("createdAt");

-- CreateIndex
CREATE INDEX "Expense_storeId_createdAt_idx" ON "Expense"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "Expense_salaryUserId_idx" ON "Expense"("salaryUserId");

-- CreateIndex
CREATE INDEX "Expense_accountingBatchId_idx" ON "Expense"("accountingBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingBatch_reference_key" ON "AccountingBatch"("reference");

-- CreateIndex
CREATE INDEX "AccountingBatch_accountingStatus_createdAt_idx" ON "AccountingBatch"("accountingStatus", "createdAt");

-- CreateIndex
CREATE INDEX "AccountingBatch_accountingPeriod_idx" ON "AccountingBatch"("accountingPeriod");

-- CreateIndex
CREATE INDEX "AccountingBatch_storeId_accountingStatus_idx" ON "AccountingBatch"("storeId", "accountingStatus");

-- CreateIndex
CREATE INDEX "OrderCacheOutbox_isPending_updatedAt_idx" ON "OrderCacheOutbox"("isPending", "updatedAt");

-- CreateIndex
CREATE INDEX "OrderCacheOutbox_leaseUntil_idx" ON "OrderCacheOutbox"("leaseUntil");

-- CreateIndex
CREATE INDEX "ActivityLog_module_createdAt_idx" ON "ActivityLog"("module", "createdAt");

-- CreateIndex
CREATE INDEX "ActivityLog_entityType_entityId_idx" ON "ActivityLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "ActivityLog_actorId_idx" ON "ActivityLog"("actorId");

-- CreateIndex
CREATE INDEX "ActivityLog_createdAt_idx" ON "ActivityLog"("createdAt");

-- CreateIndex
CREATE INDEX "Notification_storeId_isRead_idx" ON "Notification"("storeId", "isRead");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE INDEX "Notification_code_entityId_idx" ON "Notification"("code", "entityId");

-- CreateIndex
CREATE INDEX "Notification_orderId_idx" ON "Notification"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyKey_key_key" ON "IdempotencyKey"("key");

-- CreateIndex
CREATE INDEX "IdempotencyKey_createdAt_idx" ON "IdempotencyKey"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReportExport_token_key" ON "ReportExport"("token");

-- CreateIndex
CREATE INDEX "ReportExport_userId_createdAt_idx" ON "ReportExport"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ReportExport_status_idx" ON "ReportExport"("status");

-- CreateIndex
CREATE INDEX "ReportExport_createdAt_idx" ON "ReportExport"("createdAt");

-- CreateIndex
CREATE INDEX "CommunicationAccount_storeId_platform_idx" ON "CommunicationAccount"("storeId", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationAccount_platform_externalAccountId_key" ON "CommunicationAccount"("platform", "externalAccountId");

-- CreateIndex
CREATE INDEX "CommunicationIdentity_customerId_idx" ON "CommunicationIdentity"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationIdentity_accountId_externalUserId_key" ON "CommunicationIdentity"("accountId", "externalUserId");

-- CreateIndex
CREATE INDEX "CommunicationConversation_externalConversationId_idx" ON "CommunicationConversation"("externalConversationId");

-- CreateIndex
CREATE INDEX "CommunicationConversation_orderId_idx" ON "CommunicationConversation"("orderId");

-- CreateIndex
CREATE INDEX "CommunicationConversation_lastMessageAt_idx" ON "CommunicationConversation"("lastMessageAt");

-- CreateIndex
CREATE INDEX "CommunicationConversation_identityId_idx" ON "CommunicationConversation"("identityId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationConversation_accountId_identityId_key" ON "CommunicationConversation"("accountId", "identityId");

-- CreateIndex
CREATE INDEX "CommunicationMessage_replyToMessageId_idx" ON "CommunicationMessage"("replyToMessageId");

-- CreateIndex
CREATE INDEX "CommunicationMessage_orderId_idx" ON "CommunicationMessage"("orderId");

-- CreateIndex
CREATE INDEX "CommunicationMessage_orderReference_idx" ON "CommunicationMessage"("orderReference");

-- CreateIndex
CREATE INDEX "CommunicationMessage_sentAt_idx" ON "CommunicationMessage"("sentAt");

-- CreateIndex
CREATE INDEX "CommunicationMessage_conversationId_updatedAt_idx" ON "CommunicationMessage"("conversationId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationMessage_conversationId_externalMessageId_key" ON "CommunicationMessage"("conversationId", "externalMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationMessage_conversationId_requestId_key" ON "CommunicationMessage"("conversationId", "requestId");

-- CreateIndex
CREATE INDEX "CommunicationPendingStatus_accountId_receivedAt_idx" ON "CommunicationPendingStatus"("accountId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationPendingStatus_accountId_externalMessageId_kind_key" ON "CommunicationPendingStatus"("accountId", "externalMessageId", "kind");

-- CreateIndex
CREATE INDEX "CommunicationReadState_userId_idx" ON "CommunicationReadState"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationReadState_conversationId_userId_key" ON "CommunicationReadState"("conversationId", "userId");

-- CreateIndex
CREATE INDEX "CommunicationAttachment_messageId_idx" ON "CommunicationAttachment"("messageId");

-- CreateIndex
CREATE UNIQUE INDEX "MediaFolder_path_key" ON "MediaFolder"("path");

-- CreateIndex
CREATE INDEX "MediaFolder_parentId_idx" ON "MediaFolder"("parentId");

-- CreateIndex
CREATE INDEX "MediaFolder_deletedAt_idx" ON "MediaFolder"("deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_storageKey_key" ON "MediaAsset"("storageKey");

-- CreateIndex
CREATE INDEX "MediaAsset_folderId_deletedAt_idx" ON "MediaAsset"("folderId", "deletedAt");

-- CreateIndex
CREATE INDEX "MediaAsset_deletedAt_idx" ON "MediaAsset"("deletedAt");

-- CreateIndex
CREATE INDEX "MediaAsset_mimeType_idx" ON "MediaAsset"("mimeType");

-- CreateIndex
CREATE INDEX "MediaReference_sourceType_sourceId_idx" ON "MediaReference"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "MediaReference_assetId_idx" ON "MediaReference"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "MediaReference_assetId_sourceType_sourceId_fieldName_url_key" ON "MediaReference"("assetId", "sourceType", "sourceId", "fieldName", "url");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAlias_legacyKey_key" ON "MediaAlias"("legacyKey");

-- CreateIndex
CREATE INDEX "MediaAlias_assetId_idx" ON "MediaAlias"("assetId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_globalRoleId_fkey" FOREIGN KEY ("globalRoleId") REFERENCES "Role"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleDependencyChoice" ADD CONSTRAINT "RoleDependencyChoice_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreDeliveryChargeGroup" ADD CONSTRAINT "StoreDeliveryChargeGroup_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreDeliveryChargeDistrict" ADD CONSTRAINT "StoreDeliveryChargeDistrict_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreDeliveryChargeDistrict" ADD CONSTRAINT "StoreDeliveryChargeDistrict_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StoreDeliveryChargeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorePrintDocumentSetting" ADD CONSTRAINT "StorePrintDocumentSetting_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceSiteConfig" ADD CONSTRAINT "EcommerceSiteConfig_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceSiteConfig" ADD CONSTRAINT "EcommerceSiteConfig_orderStoreId_fkey" FOREIGN KEY ("orderStoreId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceSiteStore" ADD CONSTRAINT "EcommerceSiteStore_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceSiteStore" ADD CONSTRAINT "EcommerceSiteStore_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceSiteProduct" ADD CONSTRAINT "EcommerceSiteProduct_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceSiteProduct" ADD CONSTRAINT "EcommerceSiteProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceApiCredential" ADD CONSTRAINT "EcommerceApiCredential_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceCustomerAccount" ADD CONSTRAINT "EcommerceCustomerAccount_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceCustomerAccount" ADD CONSTRAINT "EcommerceCustomerAccount_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceCustomerSession" ADD CONSTRAINT "EcommerceCustomerSession_accountId_siteId_fkey" FOREIGN KEY ("accountId", "siteId") REFERENCES "EcommerceCustomerAccount"("id", "siteId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceOrder" ADD CONSTRAINT "EcommerceOrder_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceOrder" ADD CONSTRAINT "EcommerceOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceOrder" ADD CONSTRAINT "EcommerceOrder_customerAccountId_fkey" FOREIGN KEY ("customerAccountId") REFERENCES "EcommerceCustomerAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceIdempotencyRecord" ADD CONSTRAINT "EcommerceIdempotencyRecord_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceIdempotencyRecord" ADD CONSTRAINT "EcommerceIdempotencyRecord_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceTrackingLog" ADD CONSTRAINT "EcommerceTrackingLog_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceTrackingLog" ADD CONSTRAINT "EcommerceTrackingLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceTrackingConfig" ADD CONSTRAINT "EcommerceTrackingConfig_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceTrackingEvent" ADD CONSTRAINT "EcommerceTrackingEvent_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceTrackingEvent" ADD CONSTRAINT "EcommerceTrackingEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceCart" ADD CONSTRAINT "EcommerceCart_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceCart" ADD CONSTRAINT "EcommerceCart_customerAccountId_fkey" FOREIGN KEY ("customerAccountId") REFERENCES "EcommerceCustomerAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceCoupon" ADD CONSTRAINT "EcommerceCoupon_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommercePaymentConfig" ADD CONSTRAINT "EcommercePaymentConfig_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommercePayment" ADD CONSTRAINT "EcommercePayment_orderId_siteId_fkey" FOREIGN KEY ("orderId", "siteId") REFERENCES "EcommerceOrder"("orderId", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceAnalyticsConfig" ADD CONSTRAINT "EcommerceAnalyticsConfig_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceVisitorSession" ADD CONSTRAINT "EcommerceVisitorSession_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorePaymentConfig" ADD CONSTRAINT "StorePaymentConfig_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommercePage" ADD CONSTRAINT "EcommercePage_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceBanner" ADD CONSTRAINT "EcommerceBanner_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_customerAccountId_fkey" FOREIGN KEY ("customerAccountId") REFERENCES "EcommerceCustomerAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceWishlist" ADD CONSTRAINT "EcommerceWishlist_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceWishlist" ADD CONSTRAINT "EcommerceWishlist_customerAccountId_fkey" FOREIGN KEY ("customerAccountId") REFERENCES "EcommerceCustomerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceWishlistItem" ADD CONSTRAINT "EcommerceWishlistItem_wishlistId_fkey" FOREIGN KEY ("wishlistId") REFERENCES "EcommerceWishlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommerceWishlistItem" ADD CONSTRAINT "EcommerceWishlistItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcommercePasswordResetToken" ADD CONSTRAINT "EcommercePasswordResetToken_accountId_siteId_fkey" FOREIGN KEY ("accountId", "siteId") REFERENCES "EcommerceCustomerAccount"("id", "siteId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryAttribute" ADD CONSTRAINT "CategoryAttribute_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryAttributeOption" ADD CONSTRAINT "CategoryAttributeOption_categoryAttributeId_fkey" FOREIGN KEY ("categoryAttributeId") REFERENCES "CategoryAttribute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCategoryAttribute" ADD CONSTRAINT "ProductCategoryAttribute_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCategoryAttribute" ADD CONSTRAINT "ProductCategoryAttribute_categoryAttributeId_fkey" FOREIGN KEY ("categoryAttributeId") REFERENCES "CategoryAttribute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCategoryAttribute" ADD CONSTRAINT "ProductCategoryAttribute_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "CategoryAttributeOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategorySizeGuide" ADD CONSTRAINT "CategorySizeGuide_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttributeValue" ADD CONSTRAINT "AttributeValue_attributeId_fkey" FOREIGN KEY ("attributeId") REFERENCES "Attribute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductSpecification" ADD CONSTRAINT "ProductSpecification_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductTag" ADD CONSTRAINT "ProductTag_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAttribute" ADD CONSTRAINT "ProductAttribute_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAttribute" ADD CONSTRAINT "ProductAttribute_attributeId_fkey" FOREIGN KEY ("attributeId") REFERENCES "Attribute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAttributeValue" ADD CONSTRAINT "ProductAttributeValue_productAttributeId_fkey" FOREIGN KEY ("productAttributeId") REFERENCES "ProductAttribute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAttributeValue" ADD CONSTRAINT "ProductAttributeValue_attributeValueId_fkey" FOREIGN KEY ("attributeValueId") REFERENCES "AttributeValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariantAttribute" ADD CONSTRAINT "ProductVariantAttribute_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariantAttribute" ADD CONSTRAINT "ProductVariantAttribute_attributeValueId_fkey" FOREIGN KEY ("attributeValueId") REFERENCES "AttributeValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockItem" ADD CONSTRAINT "StockItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockItem" ADD CONSTRAINT "StockItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryBalance" ADD CONSTRAINT "InventoryBalance_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryBalance" ADD CONSTRAINT "InventoryBalance_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryRack" ADD CONSTRAINT "InventoryRack_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryRack" ADD CONSTRAINT "InventoryRack_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RackStock" ADD CONSTRAINT "RackStock_rackId_fkey" FOREIGN KEY ("rackId") REFERENCES "InventoryRack"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RackStock" ADD CONSTRAINT "RackStock_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RackPending" ADD CONSTRAINT "RackPending_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RackPending" ADD CONSTRAINT "RackPending_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadyParcelBatch" ADD CONSTRAINT "ReadyParcelBatch_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadyParcelBatchOrder" ADD CONSTRAINT "ReadyParcelBatchOrder_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ReadyParcelBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadyParcelBatchOrder" ADD CONSTRAINT "ReadyParcelBatchOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadyParcelBatchEvent" ADD CONSTRAINT "ReadyParcelBatchEvent_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ReadyParcelBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_sourceStoreId_fkey" FOREIGN KEY ("sourceStoreId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_destinationStoreId_fkey" FOREIGN KEY ("destinationStoreId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "OrderLine"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_purchaseLineId_fkey" FOREIGN KEY ("purchaseLineId") REFERENCES "PurchaseLine"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_receiptLineId_fkey" FOREIGN KEY ("receiptLineId") REFERENCES "PurchaseReceiptLine"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_adjustmentLineId_fkey" FOREIGN KEY ("adjustmentLineId") REFERENCES "InventoryAdjustmentLine"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_transferLineId_fkey" FOREIGN KEY ("transferLineId") REFERENCES "TransferLine"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_reversesMovementId_fkey" FOREIGN KEY ("reversesMovementId") REFERENCES "InventoryMovement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryAdjustment" ADD CONSTRAINT "InventoryAdjustment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryAdjustmentLine" ADD CONSTRAINT "InventoryAdjustmentLine_adjustmentId_fkey" FOREIGN KEY ("adjustmentId") REFERENCES "InventoryAdjustment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryAdjustmentLine" ADD CONSTRAINT "InventoryAdjustmentLine_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_fromStoreId_fkey" FOREIGN KEY ("fromStoreId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_toStoreId_fkey" FOREIGN KEY ("toStoreId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferLine" ADD CONSTRAINT "TransferLine_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "Transfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferLine" ADD CONSTRAINT "TransferLine_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReceipt" ADD CONSTRAINT "PurchaseReceipt_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReceipt" ADD CONSTRAINT "PurchaseReceipt_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReceiptLine" ADD CONSTRAINT "PurchaseReceiptLine_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "PurchaseReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseReceiptLine" ADD CONSTRAINT "PurchaseReceiptLine_purchaseLineId_fkey" FOREIGN KEY ("purchaseLineId") REFERENCES "PurchaseLine"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PurchaseReceiptLine" ADD CONSTRAINT "PurchaseReceiptLine_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAddress" ADD CONSTRAINT "CustomerAddress_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_originalOrderId_fkey" FOREIGN KEY ("originalOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_readyParcelRackOutBatchId_fkey" FOREIGN KEY ("readyParcelRackOutBatchId") REFERENCES "ReadyParcelBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderLabel" ADD CONSTRAINT "OrderLabel_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_sourceOrderLineId_fkey" FOREIGN KEY ("sourceOrderLineId") REFERENCES "OrderLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderStatusHistory" ADD CONSTRAINT "OrderStatusHistory_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderDeliveryLog" ADD CONSTRAINT "OrderDeliveryLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderDeliveryLog" ADD CONSTRAINT "OrderDeliveryLog_courierEventId_fkey" FOREIGN KEY ("courierEventId") REFERENCES "CourierEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnEntry" ADD CONSTRAINT "ReturnEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnEntry" ADD CONSTRAINT "ReturnEntry_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "OrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExchangeLink" ADD CONSTRAINT "ExchangeLink_originalOrderId_fkey" FOREIGN KEY ("originalOrderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExchangeLink" ADD CONSTRAINT "ExchangeLink_originalLineId_fkey" FOREIGN KEY ("originalLineId") REFERENCES "OrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExchangeLink" ADD CONSTRAINT "ExchangeLink_exchangeOrderId_fkey" FOREIGN KEY ("exchangeOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "OrderLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierAccount" ADD CONSTRAINT "CourierAccount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierConsignment" ADD CONSTRAINT "CourierConsignment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BulkOperationCandidate" ADD CONSTRAINT "BulkOperationCandidate_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "BulkOperation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BulkOperationCandidate" ADD CONSTRAINT "BulkOperationCandidate_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierBookingAttempt" ADD CONSTRAINT "CourierBookingAttempt_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierEvent" ADD CONSTRAINT "CourierEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierEvent" ADD CONSTRAINT "CourierEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_courierAccountId_fkey" FOREIGN KEY ("courierAccountId") REFERENCES "CourierAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_courierEventId_fkey" FOREIGN KEY ("courierEventId") REFERENCES "CourierEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierPayment" ADD CONSTRAINT "CourierPayment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierPayment" ADD CONSTRAINT "CourierPayment_courierAccountId_fkey" FOREIGN KEY ("courierAccountId") REFERENCES "CourierAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderPaymentAssociation" ADD CONSTRAINT "OrderPaymentAssociation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderPaymentAssociation" ADD CONSTRAINT "OrderPaymentAssociation_courierPaymentId_fkey" FOREIGN KEY ("courierPaymentId") REFERENCES "CourierPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderCollectable" ADD CONSTRAINT "OrderCollectable_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderCollection" ADD CONSTRAINT "OrderCollection_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderCharge" ADD CONSTRAINT "OrderCharge_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentBatch" ADD CONSTRAINT "PaymentBatch_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentBatch" ADD CONSTRAINT "PaymentBatch_accountingBatchId_fkey" FOREIGN KEY ("accountingBatchId") REFERENCES "AccountingBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentBatchOrder" ADD CONSTRAINT "PaymentBatchOrder_paymentBatchId_fkey" FOREIGN KEY ("paymentBatchId") REFERENCES "PaymentBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentBatchOrder" ADD CONSTRAINT "PaymentBatchOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_salaryUserId_fkey" FOREIGN KEY ("salaryUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_accountingBatchId_fkey" FOREIGN KEY ("accountingBatchId") REFERENCES "AccountingBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingBatch" ADD CONSTRAINT "AccountingBatch_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationAccount" ADD CONSTRAINT "CommunicationAccount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationIdentity" ADD CONSTRAINT "CommunicationIdentity_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CommunicationAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationIdentity" ADD CONSTRAINT "CommunicationIdentity_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationConversation" ADD CONSTRAINT "CommunicationConversation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CommunicationAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationConversation" ADD CONSTRAINT "CommunicationConversation_identityId_fkey" FOREIGN KEY ("identityId") REFERENCES "CommunicationIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationConversation" ADD CONSTRAINT "CommunicationConversation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationMessage" ADD CONSTRAINT "CommunicationMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "CommunicationConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationMessage" ADD CONSTRAINT "CommunicationMessage_replyToMessageId_fkey" FOREIGN KEY ("replyToMessageId") REFERENCES "CommunicationMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationMessage" ADD CONSTRAINT "CommunicationMessage_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationPendingStatus" ADD CONSTRAINT "CommunicationPendingStatus_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CommunicationAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationReadState" ADD CONSTRAINT "CommunicationReadState_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "CommunicationConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationAttachment" ADD CONSTRAINT "CommunicationAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "CommunicationMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaFolder" ADD CONSTRAINT "MediaFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "MediaFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "MediaFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaReference" ADD CONSTRAINT "MediaReference_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "MediaAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaAlias" ADD CONSTRAINT "MediaAlias_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "MediaAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Database-only objects (not expressible in the Prisma schema - see header).
-- ---------------------------------------------------------------------------

-- Database-only policy: each inventory movement must reference exactly the
-- document line(s) allowed by its reference type.
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_exact_typed_line_ref" CHECK (
  ("referenceType" = 'ORDER' AND "orderLineId" IS NOT NULL AND "purchaseLineId" IS NULL AND "receiptLineId" IS NULL AND "adjustmentLineId" IS NULL AND "transferLineId" IS NULL)
  OR ("referenceType" = 'PURCHASE' AND "orderLineId" IS NULL AND "purchaseLineId" IS NOT NULL AND "adjustmentLineId" IS NULL AND "transferLineId" IS NULL)
  OR ("referenceType" = 'ADJUSTMENT' AND "orderLineId" IS NULL AND "purchaseLineId" IS NULL AND "receiptLineId" IS NULL AND "adjustmentLineId" IS NOT NULL AND "transferLineId" IS NULL)
  OR ("referenceType" = 'TRANSFER' AND "orderLineId" IS NULL AND "purchaseLineId" IS NULL AND "receiptLineId" IS NULL AND "adjustmentLineId" IS NULL AND "transferLineId" IS NOT NULL)
);

-- Database-only partial uniqueness policy for unfinished Ready Parcel batches.
-- Paused and in-progress are both unfinished. A batch must be completed or
-- explicitly discarded before another one can be started for the same store.
CREATE UNIQUE INDEX "ReadyParcelBatch_one_unfinished_per_store"
    ON "ReadyParcelBatch"("storeId")
    WHERE "status" IN ('IN_PROGRESS', 'PAUSED');

-- Database-only transactional invalidation triggers for the optional order-detail cache.
CREATE OR REPLACE FUNCTION bms_enqueue_order_cache_invalidation(p_order_id TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS E'
DECLARE
    v_deleted BOOLEAN\073
BEGIN
    IF p_order_id IS NULL OR p_order_id = '''' THEN
        RETURN\073
    END IF\073

    -- This also preserves the deleted marker for child-row cascade triggers.
    SELECT NOT EXISTS (SELECT 1 FROM "Order" WHERE "id" = p_order_id) INTO v_deleted\073

    INSERT INTO "OrderCacheOutbox" (
        "orderId", "generation", "processedGeneration", "isPending", "isDeleted", "createdAt", "updatedAt"
    ) VALUES (
        p_order_id, 1, 0, true, v_deleted, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
    ON CONFLICT ("orderId") DO UPDATE SET
        "generation" = "OrderCacheOutbox"."generation" + 1,
        "isPending" = true,
        "isDeleted" = EXCLUDED."isDeleted",
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP\073
END\073
';

CREATE OR REPLACE FUNCTION bms_order_cache_row_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS E'
DECLARE
    v_new JSONB\073
    v_old JSONB\073
    v_id TEXT\073
    v_order_id TEXT\073
BEGIN
    IF TG_OP <> ''DELETE'' THEN
        v_new := to_jsonb(NEW)\073
    END IF\073
    IF TG_OP <> ''INSERT'' THEN
        v_old := to_jsonb(OLD)\073
    END IF\073

    IF TG_TABLE_NAME = ''Order'' THEN
        -- The order read model also contains a child-order summary and, for an
        -- exchange child, its original order''s code. Enqueue the row itself,
        -- both old/new parents, and every child that embeds this row. Sorting
        -- the affected IDs gives concurrent multi-order writes a stable lock
        -- order on OrderCacheOutbox rows.
        FOR v_order_id IN
            SELECT DISTINCT affected."orderId"
            FROM (
                SELECT NULLIF(v_old ->> ''id'', '''') AS "orderId"
                UNION ALL
                SELECT NULLIF(v_new ->> ''id'', '''')
                UNION ALL
                SELECT NULLIF(v_old ->> ''originalOrderId'', '''')
                UNION ALL
                SELECT NULLIF(v_new ->> ''originalOrderId'', '''')
                UNION ALL
                SELECT child."id"
                FROM "Order" AS child
                WHERE child."originalOrderId" IN (v_old ->> ''id'', v_new ->> ''id'')
            ) AS affected
            WHERE affected."orderId" IS NOT NULL
            ORDER BY affected."orderId"
        LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    ELSIF TG_TABLE_NAME = ''ExchangeLink'' THEN
        -- Both the original order''s link list and the replacement order''s
        -- inbound-link list are included in the cached detail projection.
        FOR v_order_id IN
            SELECT DISTINCT affected."orderId"
            FROM (
                SELECT NULLIF(v_old ->> ''originalOrderId'', '''') AS "orderId"
                UNION ALL
                SELECT NULLIF(v_new ->> ''originalOrderId'', '''')
                UNION ALL
                SELECT NULLIF(v_old ->> ''exchangeOrderId'', '''')
                UNION ALL
                SELECT NULLIF(v_new ->> ''exchangeOrderId'', '''')
            ) AS affected
            WHERE affected."orderId" IS NOT NULL
            ORDER BY affected."orderId"
        LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    ELSIF TG_TABLE_NAME = ''Customer'' THEN
        v_id := COALESCE(v_new ->> ''id'', v_old ->> ''id'')\073
        FOR v_order_id IN SELECT "id" FROM "Order" WHERE "customerId" = v_id ORDER BY "id" LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    ELSIF TG_TABLE_NAME = ''Store'' THEN
        v_id := COALESCE(v_new ->> ''id'', v_old ->> ''id'')\073
        FOR v_order_id IN SELECT "id" FROM "Order" WHERE "storeId" = v_id ORDER BY "id" LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    ELSIF TG_TABLE_NAME = ''CourierPayment'' THEN
        FOR v_order_id IN
            SELECT DISTINCT association."orderId"
            FROM "OrderPaymentAssociation" AS association
            WHERE association."courierPaymentId" IN (
                COALESCE(v_new ->> ''id'', v_old ->> ''id''),
                CASE WHEN v_new ->> ''id'' IS DISTINCT FROM v_old ->> ''id'' THEN v_old ->> ''id'' ELSE NULL END
            )
            ORDER BY association."orderId"
        LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    ELSIF TG_TABLE_NAME = ''EcommerceSite'' THEN
        -- ecommerceOrder.site.name/slug are part of the cached projection.
        v_id := COALESCE(v_new ->> ''id'', v_old ->> ''id'')\073
        FOR v_order_id IN
            SELECT DISTINCT ecommerce."orderId"
            FROM "EcommerceOrder" AS ecommerce
            WHERE ecommerce."siteId" = v_id
            ORDER BY ecommerce."orderId"
        LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    ELSIF TG_TABLE_NAME = ''OrderLine'' THEN
        -- Exchange summaries embed the replacement order''s line SKU, quantity,
        -- and status, so line changes also invalidate its original order.
        FOR v_order_id IN
            WITH touched_orders AS (
                SELECT NULLIF(v_old ->> ''orderId'', '''') AS "orderId"
                UNION
                SELECT NULLIF(v_new ->> ''orderId'', '''')
            ), affected AS (
                SELECT "orderId" FROM touched_orders
                UNION
                SELECT parent."originalOrderId"
                FROM "Order" AS parent
                JOIN touched_orders ON touched_orders."orderId" = parent."id"
                WHERE parent."originalOrderId" IS NOT NULL
            )
            SELECT DISTINCT affected."orderId"
            FROM affected
            WHERE affected."orderId" IS NOT NULL
            ORDER BY affected."orderId"
        LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    ELSE
        -- All other included child records expose their owning orderId directly.
        FOR v_order_id IN
            SELECT DISTINCT affected."orderId"
            FROM (
                SELECT NULLIF(v_old ->> ''orderId'', '''') AS "orderId"
                UNION ALL
                SELECT NULLIF(v_new ->> ''orderId'', '''')
            ) AS affected
            WHERE affected."orderId" IS NOT NULL
            ORDER BY affected."orderId"
        LOOP
            PERFORM bms_enqueue_order_cache_invalidation(v_order_id)\073
        END LOOP\073
    END IF\073

    IF TG_OP = ''DELETE'' THEN
        RETURN OLD\073
    END IF\073
    RETURN NEW\073
END\073
';

CREATE TRIGGER bms_order_cache_order
    AFTER INSERT OR UPDATE OR DELETE ON "Order"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_customer
    AFTER UPDATE OR DELETE ON "Customer"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_store
    AFTER UPDATE OR DELETE ON "Store"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_order_line
    AFTER INSERT OR UPDATE OR DELETE ON "OrderLine"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_status_history
    AFTER INSERT OR UPDATE OR DELETE ON "OrderStatusHistory"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_delivery_log
    AFTER INSERT OR UPDATE OR DELETE ON "OrderDeliveryLog"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_consignment
    AFTER INSERT OR UPDATE OR DELETE ON "CourierConsignment"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_courier_event
    AFTER INSERT OR UPDATE OR DELETE ON "CourierEvent"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_courier_status_override
    AFTER INSERT OR UPDATE OR DELETE ON "CourierStatusOverride"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_return_entry
    AFTER INSERT OR UPDATE OR DELETE ON "ReturnEntry"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_exchange_link
    AFTER INSERT OR UPDATE OR DELETE ON "ExchangeLink"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_refund
    AFTER INSERT OR UPDATE OR DELETE ON "Refund"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_payment_association
    AFTER INSERT OR UPDATE OR DELETE ON "OrderPaymentAssociation"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_courier_payment
    AFTER INSERT OR UPDATE OR DELETE ON "CourierPayment"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_ecommerce_order
    AFTER INSERT OR UPDATE OR DELETE ON "EcommerceOrder"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_ecommerce_tracking_log
    AFTER INSERT OR UPDATE OR DELETE ON "EcommerceTrackingLog"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_ecommerce_tracking_event
    AFTER INSERT OR UPDATE OR DELETE ON "EcommerceTrackingEvent"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
CREATE TRIGGER bms_order_cache_ecommerce_site
    AFTER UPDATE OR DELETE ON "EcommerceSite"
    FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();

-- Order detail caches include labels. Invalidate them in the same transaction as label writes.
CREATE TRIGGER bms_order_cache_order_label
  AFTER INSERT OR UPDATE OR DELETE ON "OrderLabel"
  FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
