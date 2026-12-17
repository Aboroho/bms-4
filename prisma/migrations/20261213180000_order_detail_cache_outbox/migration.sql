-- Durable, trigger-maintained invalidation queue for Redis order-detail cache.
-- The queue deliberately survives Order deletion and contains only hashed index
-- references written by the application (never raw customer phone numbers).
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

CREATE INDEX "OrderCacheOutbox_isPending_updatedAt_idx"
    ON "OrderCacheOutbox" ("isPending", "updatedAt");
CREATE INDEX "OrderCacheOutbox_leaseUntil_idx"
    ON "OrderCacheOutbox" ("leaseUntil");

-- Existing orders start at generation zero and a subsequent row-level trigger
-- increments their generation in the same transaction as each related write.
INSERT INTO "OrderCacheOutbox" ("orderId", "generation", "processedGeneration", "isPending", "isDeleted")
SELECT "id", 0, 0, false, false FROM "Order"
ON CONFLICT ("orderId") DO NOTHING;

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
