-- Two new, independent store assignments.
--
--   UserStore          -> unchanged: the general store scope that inventory,
--                         purchases, transfers and every other store-scoped
--                         module already resolve through getStoreContext().
--   UserOrderStore     -> stores a user may create customer orders from.
--   UserStockViewStore -> stores whose stock a user may read (Stock page and
--                         the order picker's visible-scope quantity).
--
-- A store may appear in more than one assignment, and each table keeps its own
-- (userId, storeId) uniqueness, and readers deduplicate the union themselves.
--
-- Existing-user backfill: every current UserStore row seeds BOTH new
-- assignments, so nobody loses access when this ships. From then on the two
-- assignments are edited independently and the general scope is untouched.

CREATE TABLE "UserOrderStore" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserOrderStore_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserOrderStore_userId_storeId_key" ON "UserOrderStore"("userId", "storeId");
CREATE INDEX "UserOrderStore_storeId_idx" ON "UserOrderStore"("storeId");

ALTER TABLE "UserOrderStore"
  ADD CONSTRAINT "UserOrderStore_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserOrderStore"
  ADD CONSTRAINT "UserOrderStore_storeId_fkey"
  FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "UserStockViewStore" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserStockViewStore_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserStockViewStore_userId_storeId_key" ON "UserStockViewStore"("userId", "storeId");
CREATE INDEX "UserStockViewStore_storeId_idx" ON "UserStockViewStore"("storeId");

ALTER TABLE "UserStockViewStore"
  ADD CONSTRAINT "UserStockViewStore_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserStockViewStore"
  ADD CONSTRAINT "UserStockViewStore_storeId_fkey"
  FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing users keep exactly the access they have today: the general scope is
-- copied once into each new assignment and never modified afterwards.
INSERT INTO "UserOrderStore" ("id", "userId", "storeId", "createdAt")
SELECT 'uos' || replace(gen_random_uuid()::text, '-', ''), "userId", "storeId", now()
FROM "UserStore";

INSERT INTO "UserStockViewStore" ("id", "userId", "storeId", "createdAt")
SELECT 'svs' || replace(gen_random_uuid()::text, '-', ''), "userId", "storeId", now()
FROM "UserStore";
