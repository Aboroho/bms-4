-- Store-scoped delivery-charge configuration.
--
-- Ownership moves from the Ecommerce site to the physical store: a store holds
-- one default charge plus priority-ordered district groups, and an Ecommerce
-- site inherits the rates of the store in EcommerceSiteConfig.orderStoreId.
--
-- Data policy for this migration:
--   * The schema change is additive first: the new store columns and tables are
--     created while the old EcommerceSiteConfig columns still hold the source
--     configuration.
--   * Every site's previous delivery configuration (default charge, free-shipping
--     threshold and the full shippingRules JSON, including legacy district maps
--     and priority templates) is written to the activity log as a system audit
--     record before anything is dropped, so nothing is silently discarded. The
--     free-shipping threshold has no equivalent in the store model and survives
--     only in that record.
--   * Delivery rules are mapped onto the store referenced by orderStoreId:
--     priority templates become store groups (highest priority first, so a
--     district that two templates shared stays on the winning template), a
--     legacy districtCharges map becomes one group per distinct amount, and
--     shippingRules.defaultCharge (else defaultDeliveryCharge) becomes the store
--     default.
--   * Sites without a connected store keep their configuration only in the audit
--     record: there is no store that could own it.
--   * Sites that share a store must agree. If two storefronts on the same store
--     have different delivery configurations this migration stops with an
--     explicit list and leaves every row untouched (the transaction rolls back),
--     so an operator can resolve the conflict deliberately.
--   * Existing orders keep their stored Order.deliveryCharge, and nothing here
--     rewrites historical orders.

-- ---------------------------------------------------------------------------
-- 1. Additive schema
-- ---------------------------------------------------------------------------
ALTER TABLE "Store" ADD COLUMN "defaultDeliveryCharge" DECIMAL(14, 2) NOT NULL DEFAULT 0;

CREATE TABLE "StoreDeliveryChargeGroup" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "priority" INTEGER NOT NULL,
    "deliveryCharge" DECIMAL(14, 2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StoreDeliveryChargeGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StoreDeliveryChargeDistrict" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "districtKey" VARCHAR(100) NOT NULL,

    CONSTRAINT "StoreDeliveryChargeDistrict_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StoreDeliveryChargeGroup_storeId_priority_key" ON "StoreDeliveryChargeGroup"("storeId", "priority");
CREATE INDEX "StoreDeliveryChargeGroup_storeId_idx" ON "StoreDeliveryChargeGroup"("storeId");
CREATE UNIQUE INDEX "StoreDeliveryChargeDistrict_storeId_districtKey_key" ON "StoreDeliveryChargeDistrict"("storeId", "districtKey");
CREATE INDEX "StoreDeliveryChargeDistrict_groupId_idx" ON "StoreDeliveryChargeDistrict"("groupId");

ALTER TABLE "StoreDeliveryChargeGroup" ADD CONSTRAINT "StoreDeliveryChargeGroup_storeId_fkey"
    FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoreDeliveryChargeDistrict" ADD CONSTRAINT "StoreDeliveryChargeDistrict_storeId_fkey"
    FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoreDeliveryChargeDistrict" ADD CONSTRAINT "StoreDeliveryChargeDistrict_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "StoreDeliveryChargeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 2. Refuse conflicting configurations before touching any row
--
-- Two storefronts on one store cannot both become that store's single
-- configuration. Detect it first and stop: raising here rolls the whole
-- migration back, leaving the source data exactly as it was.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  conflicts TEXT;
BEGIN
  SELECT string_agg(
           format('store %s: sites %s carry %s different delivery configurations',
                  grouped."orderStoreId", grouped.sites, grouped.fingerprints),
           E'\n')
    INTO conflicts
    FROM (
      SELECT cfg."orderStoreId" AS "orderStoreId",
             string_agg(cfg."siteId", ', ' ORDER BY cfg."siteId") AS sites,
             count(DISTINCT md5(jsonb_build_object(
               'defaultCharge', cfg."shippingRules" -> 'defaultCharge',
               'defaultDeliveryCharge', to_jsonb(cfg."defaultDeliveryCharge"),
               'districtCharges', coalesce(cfg."shippingRules" -> 'districtCharges', '{}'::jsonb),
               'templates', coalesce(cfg."shippingRules" -> 'deliveryChargeTemplates', '[]'::jsonb),
               'freeShippingThreshold', coalesce(cfg."shippingRules" -> 'freeShippingThreshold', to_jsonb(cfg."freeShippingThreshold"))
             )::text)) AS fingerprints
        FROM "EcommerceSiteConfig" cfg
       WHERE cfg."orderStoreId" IS NOT NULL
       GROUP BY cfg."orderStoreId"
      HAVING count(DISTINCT md5(jsonb_build_object(
               'defaultCharge', cfg."shippingRules" -> 'defaultCharge',
               'defaultDeliveryCharge', to_jsonb(cfg."defaultDeliveryCharge"),
               'districtCharges', coalesce(cfg."shippingRules" -> 'districtCharges', '{}'::jsonb),
               'templates', coalesce(cfg."shippingRules" -> 'deliveryChargeTemplates', '[]'::jsonb),
               'freeShippingThreshold', coalesce(cfg."shippingRules" -> 'freeShippingThreshold', to_jsonb(cfg."freeShippingThreshold"))
             )::text)) > 1
    ) grouped;

  IF conflicts IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'Store delivery-charge migration stopped: storefronts that share an order store have different delivery configurations.',
      DETAIL = conflicts,
      HINT = 'Resolve this conflict before migrating: run scripts/store-delivery-migration.mjs align mode to compare and align the sites, or connect each site to a different order store. Nothing was changed.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Preserve every source configuration in the audit log
-- ---------------------------------------------------------------------------
INSERT INTO "ActivityLog" (
    "id", "actorId", "actorName", "isSystem", "module", "action",
    "entityType", "entityId", "entityRef", "reason", "beforeData", "afterData",
    "storeId", "ipAddress", "metadata", "createdAt"
)
SELECT
    'mig' || replace(gen_random_uuid()::text, '-', ''),
    NULL,
    'Store delivery migration',
    true,
    'settings',
    CASE WHEN cfg."orderStoreId" IS NULL THEN 'STORE_DELIVERY_CONFIG_UNASSIGNED' ELSE 'STORE_DELIVERY_CONFIG_MIGRATED' END,
    'Store',
    cfg."orderStoreId",
    site."slug",
    CASE WHEN cfg."orderStoreId" IS NULL
      THEN 'Ecommerce site delivery configuration had no connected store; stored here only. Configure delivery charges on a store.'
      ELSE 'Ecommerce site delivery configuration moved to the connected store. Existing orders keep their historical delivery charge.'
    END,
    jsonb_build_object(
      'siteId', cfg."siteId",
      'siteSlug', site."slug",
      'orderStoreId', cfg."orderStoreId",
      'defaultDeliveryCharge', cfg."defaultDeliveryCharge",
      'freeShippingThreshold', cfg."freeShippingThreshold",
      'shippingRules', cfg."shippingRules"
    ),
    NULL,
    cfg."orderStoreId",
    NULL,
    jsonb_build_object('freeShippingThresholdRetired', cfg."freeShippingThreshold" IS NOT NULL
      OR (cfg."shippingRules" ? 'freeShippingThreshold')),
    CURRENT_TIMESTAMP
FROM "EcommerceSiteConfig" cfg
JOIN "EcommerceSite" site ON site."id" = cfg."siteId";

-- ---------------------------------------------------------------------------
-- 4. Store default delivery charge
--
-- Old resolution order was shippingRules.defaultCharge, then the site default.
-- ---------------------------------------------------------------------------
UPDATE "Store" store
SET "defaultDeliveryCharge" = source.charge,
    "updatedAt" = CURRENT_TIMESTAMP
FROM (
  SELECT cfg."orderStoreId" AS "storeId",
         coalesce(
           CASE WHEN cfg."shippingRules" ->> 'defaultCharge' ~ '^[0-9]+(\.[0-9]+)?$'
                THEN (cfg."shippingRules" ->> 'defaultCharge')::numeric END,
           cfg."defaultDeliveryCharge",
           0
         ) AS charge
    FROM "EcommerceSiteConfig" cfg
   WHERE cfg."orderStoreId" IS NOT NULL
) source
WHERE store."id" = source."storeId";

-- ---------------------------------------------------------------------------
-- 5. Priority templates become store groups
--
-- Ordered by descending priority so that when two templates listed the same
-- district, the district stays with the template that used to win.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  template RECORD;
  group_id TEXT;
BEGIN
  FOR template IN
    SELECT cfg."orderStoreId" AS "storeId",
           trim(entry.value ->> 'name') AS name,
           (entry.value ->> 'priority')::integer AS priority,
           (entry.value ->> 'deliveryCharge')::numeric AS charge,
           entry.value -> 'districts' AS districts,
           entry.ordinality AS position
      FROM "EcommerceSiteConfig" cfg
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(cfg."shippingRules" -> 'deliveryChargeTemplates') = 'array'
             THEN cfg."shippingRules" -> 'deliveryChargeTemplates'
             ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS entry(value, ordinality)
     WHERE cfg."orderStoreId" IS NOT NULL
       AND trim(coalesce(entry.value ->> 'name', '')) <> ''
       AND (entry.value ->> 'priority') ~ '^[0-9]+$'
       AND (entry.value ->> 'deliveryCharge') ~ '^[0-9]+(\.[0-9]+)?$'
       AND jsonb_typeof(entry.value -> 'districts') = 'array'
       AND jsonb_array_length(entry.value -> 'districts') BETWEEN 1 AND 64
     ORDER BY cfg."orderStoreId", (entry.value ->> 'priority')::integer DESC, entry.ordinality
  LOOP
    SELECT "id" INTO group_id
      FROM "StoreDeliveryChargeGroup"
     WHERE "storeId" = template."storeId" AND "priority" = template.priority;

    IF group_id IS NULL THEN
      group_id := 'sdg' || replace(gen_random_uuid()::text, '-', '');
      INSERT INTO "StoreDeliveryChargeGroup" ("id", "storeId", "name", "priority", "deliveryCharge", "createdAt", "updatedAt")
      VALUES (group_id, template."storeId", left(template.name, 80), template.priority, round(template.charge, 2), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    END IF;

    INSERT INTO "StoreDeliveryChargeDistrict" ("id", "storeId", "groupId", "district", "districtKey")
    SELECT 'sdd' || replace(gen_random_uuid()::text, '-', ''),
           template."storeId",
           group_id,
           trim(district.value #>> '{}'),
           lower(trim(district.value #>> '{}'))
      FROM jsonb_array_elements(template.districts) AS district(value)
     WHERE jsonb_typeof(district.value) = 'string'
       AND trim(district.value #>> '{}') <> ''
    ON CONFLICT ("storeId", "districtKey") DO NOTHING;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. A legacy districtCharges map becomes one group per distinct amount
--
-- The map only applied when the site had no templates, and every district paid
-- exactly its own amount, so grouping districts by amount preserves both the
-- rate and the fallback behaviour.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  band RECORD;
  group_id TEXT;
BEGIN
  FOR band IN
    SELECT legacy."orderStoreId" AS "storeId",
           legacy.amount AS charge,
           array_agg(legacy.district ORDER BY legacy.district) AS districts
      FROM (
        SELECT cfg."orderStoreId",
               trim(entry.key) AS district,
               round((entry.value)::numeric, 2) AS amount
          FROM "EcommerceSiteConfig" cfg
          CROSS JOIN LATERAL jsonb_each_text(
            CASE WHEN jsonb_typeof(cfg."shippingRules" -> 'districtCharges') = 'object'
                 THEN cfg."shippingRules" -> 'districtCharges'
                 ELSE '{}'::jsonb END
          ) AS entry(key, value)
         WHERE cfg."orderStoreId" IS NOT NULL
           AND coalesce(jsonb_array_length(
                 CASE WHEN jsonb_typeof(cfg."shippingRules" -> 'deliveryChargeTemplates') = 'array'
                      THEN cfg."shippingRules" -> 'deliveryChargeTemplates'
                      ELSE '[]'::jsonb END), 0) = 0
           AND entry.value ~ '^[0-9]+(\.[0-9]+)?$'
           AND trim(entry.key) <> ''
      ) legacy
     GROUP BY legacy."orderStoreId", legacy.amount
     ORDER BY legacy."orderStoreId", legacy.amount DESC
  LOOP
    SELECT "id" INTO group_id
      FROM "StoreDeliveryChargeGroup"
     WHERE "storeId" = band."storeId"
       AND "name" = left('District rate ' || to_char(band.charge, 'FM999999990.00'), 80);

    IF group_id IS NULL THEN
      group_id := 'sdg' || replace(gen_random_uuid()::text, '-', '');
      INSERT INTO "StoreDeliveryChargeGroup" ("id", "storeId", "name", "priority", "deliveryCharge", "createdAt", "updatedAt")
      VALUES (
        group_id,
        band."storeId",
        left('District rate ' || to_char(band.charge, 'FM999999990.00'), 80),
        1000 - (
          SELECT count(*)::integer
            FROM (
              SELECT DISTINCT round((entry2.value)::numeric, 2) AS amount
                FROM "EcommerceSiteConfig" cfg2
                CROSS JOIN LATERAL jsonb_each_text(
                  CASE WHEN jsonb_typeof(cfg2."shippingRules" -> 'districtCharges') = 'object'
                       THEN cfg2."shippingRules" -> 'districtCharges'
                       ELSE '{}'::jsonb END
                ) AS entry2(key, value)
               WHERE cfg2."orderStoreId" = band."storeId"
                 AND coalesce(jsonb_array_length(
                       CASE WHEN jsonb_typeof(cfg2."shippingRules" -> 'deliveryChargeTemplates') = 'array'
                            THEN cfg2."shippingRules" -> 'deliveryChargeTemplates'
                            ELSE '[]'::jsonb END), 0) = 0
                 AND entry2.value ~ '^[0-9]+(\.[0-9]+)?$'
                 AND trim(entry2.key) <> ''
                 AND round((entry2.value)::numeric, 2) > band.charge
            ) higher
        ),
        band.charge,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      );

      INSERT INTO "StoreDeliveryChargeDistrict" ("id", "storeId", "groupId", "district", "districtKey")
      SELECT 'sdd' || replace(gen_random_uuid()::text, '-', ''),
             band."storeId",
             group_id,
             district,
             lower(district)
        FROM unnest(band.districts) AS district
      ON CONFLICT ("storeId", "districtKey") DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Retire the site-level configuration
--
-- The columns are gone and the values live on the store (and in the audit record
-- written in step 3). EcommerceSiteConfig.orderStoreId stays: it is how the
-- site resolves the store that owns these charges.
-- ---------------------------------------------------------------------------
ALTER TABLE "EcommerceSiteConfig" DROP COLUMN "defaultDeliveryCharge";
ALTER TABLE "EcommerceSiteConfig" DROP COLUMN "freeShippingThreshold";
ALTER TABLE "EcommerceSiteConfig" DROP COLUMN "shippingRules";
