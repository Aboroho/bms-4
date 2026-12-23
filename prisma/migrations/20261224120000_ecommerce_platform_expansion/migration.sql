-- Ecommerce platform expansion: site identity/SEO + pre-order message,
-- store-scoped payment configuration, static CMS pages, banners, product
-- reviews, wishlists, password reset tokens and public rate limiting.
-- All changes are additive and existing data is preserved.

-- AlterEnum
ALTER TYPE "EcommercePaymentMethod" ADD VALUE 'SSLCOMMERZ';
ALTER TYPE "EcommercePaymentProvider" ADD VALUE 'SSLCOMMERZ';

-- CreateEnum
CREATE TYPE "EcommerceReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable: site identity + SEO (all optional)
ALTER TABLE "EcommerceSite" ADD COLUMN "logoUrl" VARCHAR(1000);
ALTER TABLE "EcommerceSite" ADD COLUMN "contactEmail" VARCHAR(191);
ALTER TABLE "EcommerceSite" ADD COLUMN "contactPhone" VARCHAR(30);
ALTER TABLE "EcommerceSite" ADD COLUMN "seoTitle" VARCHAR(200);
ALTER TABLE "EcommerceSite" ADD COLUMN "seoDescription" VARCHAR(500);

-- AlterTable: configurable pre-order message with a safe default/backfill
ALTER TABLE "EcommerceSiteConfig" ADD COLUMN "preorderMessage" VARCHAR(500) NOT NULL DEFAULT 'This item is available for pre-order. We will confirm your order and expected delivery time shortly.';

-- CreateTable: store-scoped payment configuration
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

-- CreateTable: site-scoped static CMS pages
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

-- CreateTable: site-scoped banners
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

-- CreateTable: moderated product reviews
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

-- CreateTable: site-scoped wishlists (account or opaque guest token)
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

CREATE TABLE "EcommerceWishlistItem" (
    "id" TEXT NOT NULL,
    "wishlistId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcommerceWishlistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable: single-use hashed password reset tokens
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

-- CreateTable: DB-backed public rate limiting
CREATE TABLE "EcommerceRateLimitCounter" (
    "key" VARCHAR(200) NOT NULL,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EcommerceRateLimitCounter_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateIndex
CREATE UNIQUE INDEX "EcommercePage_siteId_slug_key" ON "EcommercePage"("siteId", "slug");
CREATE INDEX "EcommercePage_siteId_isPublished_idx" ON "EcommercePage"("siteId", "isPublished");
CREATE INDEX "EcommerceBanner_siteId_placement_isActive_sortOrder_idx" ON "EcommerceBanner"("siteId", "placement", "isActive", "sortOrder");
CREATE UNIQUE INDEX "EcommerceProductReview_siteId_productId_customerAccountId_key" ON "EcommerceProductReview"("siteId", "productId", "customerAccountId");
CREATE INDEX "EcommerceProductReview_siteId_productId_status_idx" ON "EcommerceProductReview"("siteId", "productId", "status");
CREATE INDEX "EcommerceProductReview_siteId_status_createdAt_idx" ON "EcommerceProductReview"("siteId", "status", "createdAt");
CREATE UNIQUE INDEX "EcommerceWishlist_guestTokenHash_key" ON "EcommerceWishlist"("guestTokenHash");
CREATE UNIQUE INDEX "EcommerceWishlist_siteId_customerAccountId_key" ON "EcommerceWishlist"("siteId", "customerAccountId");
CREATE INDEX "EcommerceWishlist_siteId_expiresAt_idx" ON "EcommerceWishlist"("siteId", "expiresAt");
CREATE UNIQUE INDEX "EcommerceWishlistItem_wishlistId_productId_key" ON "EcommerceWishlistItem"("wishlistId", "productId");
CREATE INDEX "EcommerceWishlistItem_productId_idx" ON "EcommerceWishlistItem"("productId");
CREATE UNIQUE INDEX "EcommercePasswordResetToken_tokenHash_key" ON "EcommercePasswordResetToken"("tokenHash");
CREATE INDEX "EcommercePasswordResetToken_siteId_accountId_expiresAt_idx" ON "EcommercePasswordResetToken"("siteId", "accountId", "expiresAt");
CREATE INDEX "EcommerceRateLimitCounter_windowStart_idx" ON "EcommerceRateLimitCounter"("windowStart");

-- AddForeignKey
ALTER TABLE "StorePaymentConfig" ADD CONSTRAINT "StorePaymentConfig_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommercePage" ADD CONSTRAINT "EcommercePage_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommerceBanner" ADD CONSTRAINT "EcommerceBanner_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_customerAccountId_fkey" FOREIGN KEY ("customerAccountId") REFERENCES "EcommerceCustomerAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EcommerceProductReview" ADD CONSTRAINT "EcommerceProductReview_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EcommerceWishlist" ADD CONSTRAINT "EcommerceWishlist_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommerceWishlist" ADD CONSTRAINT "EcommerceWishlist_customerAccountId_fkey" FOREIGN KEY ("customerAccountId") REFERENCES "EcommerceCustomerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommerceWishlistItem" ADD CONSTRAINT "EcommerceWishlistItem_wishlistId_fkey" FOREIGN KEY ("wishlistId") REFERENCES "EcommerceWishlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommerceWishlistItem" ADD CONSTRAINT "EcommerceWishlistItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EcommercePasswordResetToken" ADD CONSTRAINT "EcommercePasswordResetToken_accountId_siteId_fkey" FOREIGN KEY ("accountId", "siteId") REFERENCES "EcommerceCustomerAccount"("id", "siteId") ON DELETE CASCADE ON UPDATE CASCADE;
