-- Granular exchange and line-item permissions with dependency tracking.
-- This migration does two things.
-- 1. Adds "RoleDependencyChoice", where an administrator's single pick for an
--    anyOf dependency group is stored. "RolePermission" now holds direct
--    administrator selections only, and automatic allOf prerequisites are
--    derived from the catalogue at runtime instead of being persisted.
-- 2. Replaces the obsolete broad permissions with the granular ones, mapping
--    every existing grant forward so no role loses legitimate access.

-- ---------------------------------------------------------------------------
-- 1. Dependency choices
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "RoleDependencyChoice" (
  "id"            TEXT NOT NULL,
  "roleId"        TEXT NOT NULL,
  "permissionKey" VARCHAR(100) NOT NULL,
  "chosenKey"     VARCHAR(100) NOT NULL,
  "createdAt"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RoleDependencyChoice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RoleDependencyChoice_roleId_permissionKey_key" ON "RoleDependencyChoice"("roleId", "permissionKey");
CREATE INDEX IF NOT EXISTS "RoleDependencyChoice_roleId_idx" ON "RoleDependencyChoice"("roleId");

ALTER TABLE "RoleDependencyChoice" DROP CONSTRAINT IF EXISTS "RoleDependencyChoice_roleId_fkey";
ALTER TABLE "RoleDependencyChoice" ADD CONSTRAINT "RoleDependencyChoice_roleId_fkey"
  FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 2. New permission rows
--    The catalogue is the source of truth for labels and groups, and the seed
--    keeps them in step, so these rows carry their neutral metadata here simply
--    so the grants below have something to point at.
-- ---------------------------------------------------------------------------
INSERT INTO "Permission" ("id", "key", "label", "group", "description", "scope", "riskLevel") VALUES
  (gen_random_uuid()::text, 'orders.lines.mark_delivered', 'Mark line quantities delivered', 'Line outcomes', 'Mark dispatched line quantities Delivered. Only affects line quantities - it is not order cancellation, confirmation or hold.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'returns.lines.start_processing', 'Start return processing on line quantities', 'Line outcomes', 'Move line quantities into Return processing.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'returns.lines.mark_returned', 'Mark quantities returned', 'Line outcomes', 'Mark physically received quantities Returned, putting them back into available stock.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'returns.lines.mark_damaged', 'Mark quantities damaged', 'Line outcomes', 'Mark received quantities Damaged, moving them into damaged inventory.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'returns.lines.mark_lost', 'Mark quantities lost', 'Line outcomes', 'Write quantities off as Lost.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'exchanges.view', 'View exchanges', 'Exchanges', 'View exchange history, exchange relationships and pending exchange goods receipts.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'exchanges.create', 'Create exchanges', 'Exchanges', 'Create an exchange and initiate its linked replacement order. Does not grant exchange cancellation or goods receipt.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'exchanges.cancel', 'Cancel exchanges', 'Exchanges', 'Cancel an exchange and restore eligible original quantities.', 'STORE', 'STANDARD'),
  (gen_random_uuid()::text, 'exchanges.receive', 'Receive exchange goods', 'Exchanges', 'Confirm physical receipt of the original exchanged goods.', 'STORE', 'STANDARD')
ON CONFLICT ("key") DO NOTHING;

-- Keep the elevated override inside the Exchanges group. Its dependency on
-- exchanges.receive lives in the catalogue, not in the database.
UPDATE "Permission"
SET "group" = 'Exchanges',
    "description" = 'Reverse an exchanged-goods receipt. Requires Receive exchange goods.'
WHERE "key" = 'exchanges.goods_receipt_override';

-- ---------------------------------------------------------------------------
-- 3. Carry existing grants forward (compatibility mapping only, nothing wider)
-- ---------------------------------------------------------------------------
WITH mapping ("oldKey", "newKey") AS (
  VALUES
    ('exchanges.manage', 'exchanges.view'),
    ('exchanges.manage', 'exchanges.create'),
    ('exchanges.manage', 'exchanges.cancel'),
    ('exchanges.manage', 'exchanges.receive'),
    ('returns.delivery_result', 'orders.lines.mark_delivered'),
    ('returns.process', 'returns.lines.start_processing'),
    ('returns.outcome', 'returns.lines.mark_returned'),
    ('returns.outcome', 'returns.lines.mark_damaged'),
    ('returns.outcome', 'returns.lines.mark_lost')
)
INSERT INTO "RolePermission" ("id", "roleId", "permissionId")
SELECT gen_random_uuid()::text, rp."roleId", newp."id"
FROM "RolePermission" rp
JOIN "Permission" oldp ON oldp."id" = rp."permissionId"
JOIN mapping ON mapping."oldKey" = oldp."key"
JOIN "Permission" newp ON newp."key" = mapping."newKey"
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- Exchange history, relationships and pending receipts used to be visible to
-- anyone who could open an order. Keeping "exchanges.view" for every role that
-- holds "orders.view" preserves that legitimate read access without granting
-- any new operational capability.
INSERT INTO "RolePermission" ("id", "roleId", "permissionId")
SELECT gen_random_uuid()::text, rp."roleId", viewp."id"
FROM "RolePermission" rp
JOIN "Permission" orderp ON orderp."id" = rp."permissionId" AND orderp."key" = 'orders.view'
JOIN "Permission" viewp ON viewp."key" = 'exchanges.view'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Retire the obsolete keys
--    Deleting the Permission row removes its RolePermission rows through the
--    existing ON DELETE CASCADE constraint, so no role keeps a dead grant.
-- ---------------------------------------------------------------------------
DELETE FROM "Permission"
WHERE "key" IN ('exchanges.manage', 'returns.delivery_result', 'returns.process', 'returns.outcome');
