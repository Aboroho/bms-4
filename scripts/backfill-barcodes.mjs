#!/usr/bin/env node
/**
 * Backfill missing EAN-13 barcodes for ProductVariant/StockItem rows.
 *
 * Safe/idempotent:
 * - Only fills rows where barcode is NULL/empty.
 * - Never overwrites existing barcodes.
 * - Assigns barcodes through the same DB sequence (BarcodeSequence) used by the app.
 * - Syncs ProductVariant.barcode and StockItem.barcode for the same variant.
 *
 * Usage:
 *   node scripts/backfill-barcodes.mjs           # dry-run (no writes)
 *   node scripts/backfill-barcodes.mjs --apply   # apply changes
 *
 * Requires DATABASE_URL and the current PostgreSQL schema to be migrated.
 */
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv();
const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const dryRun = !apply;

const PREFIX = '200';
const SEQ_DIGITS = 9;
const MAX_SEQUENCE = 10 ** SEQ_DIGITS - 1;
const SEQUENCE_NAME = 'variant_ean13';

function ean13CheckDigit(payload12) {
  const digits = payload12.split('').map((c) => Number(c));
  const sum = digits.reduce((acc, d, idx) => acc + d * (idx % 2 === 0 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
}

function buildEan13(payload12) {
  if (!/^\d{12}$/.test(payload12)) throw new Error(`Invalid payload: ${payload12}`);
  return `${payload12}${ean13CheckDigit(payload12)}`;
}

function barcodeFromCounter(counter) {
  if (!Number.isInteger(counter) || counter < 0 || counter > MAX_SEQUENCE) {
    throw new Error('Barcode numbering range exhausted for configured prefix.');
  }
  return buildEan13(`${PREFIX}${String(counter).padStart(SEQ_DIGITS, '0')}`);
}

function isValidEan13(value) {
  if (!/^\d{13}$/.test(value)) return false;
  return ean13CheckDigit(value.slice(0, 12)) === value[12];
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set.');
  const protocol = new URL(connectionString).protocol;
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('Barcode backfill requires a PostgreSQL DATABASE_URL.');
  }

  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, application_name: 'bms-barcode-backfill' });
  try {
    await client.connect();
    const variantMissing = await client.query(
      `SELECT v."id", v."sku", v."barcode", v."productId", p."title" AS "productTitle"
       FROM "ProductVariant" AS v
       JOIN "Product" AS p ON p."id" = v."productId"
       WHERE v."barcode" IS NULL OR v."barcode" = ''
       ORDER BY v."createdAt" ASC, v."id" ASC`,
    );
    const stockMissing = await client.query(
      `SELECT s."id", s."sku", s."variantId", s."barcode"
       FROM "StockItem" AS s
       WHERE s."barcode" IS NULL OR s."barcode" = ''
       ORDER BY s."createdAt" ASC, s."id" ASC`,
    );

    console.log(`Variants missing barcode: ${variantMissing.rowCount}`);
    console.log(`Stock items missing barcode: ${stockMissing.rowCount}`);
    console.log(`Mode: ${dryRun ? 'DRY RUN (no changes)' : 'APPLY'}`);

    if (dryRun) {
      console.log('Re-run with --apply to assign barcodes.');
      return;
    }

    let assigned = 0;
    let stockUpdated = 0;
    let stockCreated = 0;

    await client.query('BEGIN');
    try {
      // Keep the sequence at least as high as any existing internal barcode.
      // The upsert locks the row for this transaction before allocating values.
      const maxRows = await client.query(
        `SELECT COALESCE(MAX(SUBSTRING("barcode" FROM 4 FOR 9)::bigint), 0) AS "maxSeq"
         FROM (
           SELECT "barcode" FROM "ProductVariant" WHERE "barcode" ~ $1
           UNION ALL
           SELECT "barcode" FROM "StockItem" WHERE "barcode" ~ $1
         ) AS existing_barcodes`,
        [`^${PREFIX}[0-9]{10}$`],
      );
      const maxSeq = Number(maxRows.rows[0]?.maxSeq ?? 0) || 0;
      await client.query(
        `INSERT INTO "BarcodeSequence" AS sequence ("id", "counter")
         VALUES ($1, $2)
         ON CONFLICT ("id") DO UPDATE
         SET "counter" = GREATEST(sequence."counter", EXCLUDED."counter")
         RETURNING sequence."counter" AS "counter"`,
        [SEQUENCE_NAME, maxSeq],
      );

      async function nextBarcode() {
        // Try until we find a barcode not present in either table.
        for (let i = 0; i < 50; i += 1) {
          const rows = await client.query(
            `UPDATE "BarcodeSequence"
             SET "counter" = "counter" + 1
             WHERE "id" = $1
             RETURNING "counter"`,
            [SEQUENCE_NAME],
          );
          const counter = Number(rows.rows[0]?.counter);
          if (!Number.isInteger(counter) || counter < 1 || counter > MAX_SEQUENCE) {
            throw new Error('Barcode range exhausted');
          }
          const barcode = barcodeFromCounter(counter);
          const [existingVariant, existingStock] = await Promise.all([
            client.query('SELECT "id" FROM "ProductVariant" WHERE "barcode" = $1 LIMIT 1', [barcode]),
            client.query('SELECT "id" FROM "StockItem" WHERE "barcode" = $1 LIMIT 1', [barcode]),
          ]);
          if (existingVariant.rowCount === 0 && existingStock.rowCount === 0) return barcode;
        }
        throw new Error('Could not allocate a unique barcode (sequence may be behind existing data).');
      }

      for (const row of variantMissing.rows) {
        const barcode = await nextBarcode();
        const updated = await client.query(
          `UPDATE "ProductVariant" SET "barcode" = $1
           WHERE "id" = $2 AND ("barcode" IS NULL OR "barcode" = '')`,
          [barcode, row.id],
        );
        if ((updated.rowCount ?? 0) > 0) {
          assigned += 1;
          const updatedStock = await client.query(
            `UPDATE "StockItem" SET "barcode" = $1
             WHERE "variantId" = $2 AND ("barcode" IS NULL OR "barcode" = '')`,
            [barcode, row.id],
          );
          stockUpdated += updatedStock.rowCount ?? 0;
          console.log(`assigned ${barcode} -> variant ${row.sku} (${row.productTitle})`);
        }
      }

      // Sync stock items for variants that already have a barcode.
      const variantRows = await client.query(
        `SELECT "id", "barcode" FROM "ProductVariant"
         WHERE "barcode" IS NOT NULL AND "barcode" <> ''`,
      );
      for (const variant of variantRows.rows) {
        const result = await client.query(
          `UPDATE "StockItem" SET "barcode" = $1
           WHERE "variantId" = $2 AND ("barcode" IS NULL OR "barcode" = '')`,
          [variant.barcode, variant.id],
        );
        stockUpdated += result.rowCount ?? 0;
      }

      // Stock items with no barcode and no usable variant barcode.
      const remainingStock = await client.query(
        `SELECT s."id", s."sku", s."variantId" FROM "StockItem" AS s
         WHERE s."barcode" IS NULL OR s."barcode" = ''
         ORDER BY s."createdAt" ASC, s."id" ASC`,
      );
      for (const row of remainingStock.rows) {
        if (row.variantId) {
          const variant = await client.query('SELECT "barcode" FROM "ProductVariant" WHERE "id" = $1 LIMIT 1', [row.variantId]);
          const variantBarcode = variant.rows[0]?.barcode;
          if (variantBarcode) {
            const result = await client.query(
              `UPDATE "StockItem" SET "barcode" = $1
               WHERE "id" = $2 AND ("barcode" IS NULL OR "barcode" = '')`,
              [variantBarcode, row.id],
            );
            stockUpdated += result.rowCount ?? 0;
            continue;
          }
        }
        const barcode = await nextBarcode();
        await client.query(
          `UPDATE "StockItem" SET "barcode" = $1
           WHERE "id" = $2 AND ("barcode" IS NULL OR "barcode" = '')`,
          [barcode, row.id],
        );
        stockUpdated += 1;
        console.log(`assigned ${barcode} -> stock item ${row.sku}`);
      }

      // Create missing StockItem rows for barcoded variants.
      const missingStockRows = await client.query(
        `SELECT v."id" AS "variantId", v."sku", v."barcode", v."label", v."sellingPrice", v."discountPrice", v."imageUrl",
                p."id" AS "productId", p."title" AS "productTitle", p."sellingPrice" AS "productSellingPrice", p."primaryImage"
         FROM "ProductVariant" AS v
         JOIN "Product" AS p ON p."id" = v."productId"
         LEFT JOIN "StockItem" AS s ON s."variantId" = v."id"
         WHERE v."barcode" IS NOT NULL AND v."barcode" <> '' AND s."id" IS NULL`,
      );
      for (const row of missingStockRows.rows) {
        const id = `si_${row.variantId}`;
        await client.query(
          `INSERT INTO "StockItem" AS existing (
             "id", "sku", "barcode", "productId", "variantId", "title", "variantLabel",
             "listPrice", "sellingPrice", "discountPrice", "imageUrl", "isActive", "createdAt", "updatedAt"
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
           ON CONFLICT ("id") DO UPDATE
           SET "barcode" = CASE
             WHEN existing."barcode" IS NULL OR existing."barcode" = '' THEN EXCLUDED."barcode"
             ELSE existing."barcode"
           END`,
          [
            id,
            row.sku,
            row.barcode,
            row.productId,
            row.variantId,
            row.productTitle,
            row.label === 'Default' ? null : row.label,
            row.productSellingPrice,
            row.sellingPrice ?? row.productSellingPrice,
            row.discountPrice,
            row.imageUrl ?? row.primaryImage,
          ],
        );
        stockCreated += 1;
        console.log(`created stock item for variant ${row.sku} (${row.barcode})`);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }

    // Verification
    const missingVariantCount = await client.query(
      `SELECT COUNT(*)::bigint AS c FROM "ProductVariant" WHERE "barcode" IS NULL OR "barcode" = ''`,
    );
    const missingStockCount = await client.query(
      `SELECT COUNT(*)::bigint AS c FROM "StockItem" WHERE "barcode" IS NULL OR "barcode" = ''`,
    );
    const dupVariants = await client.query(
      `SELECT "barcode", COUNT(*) AS c FROM "ProductVariant"
       WHERE "barcode" IS NOT NULL GROUP BY "barcode" HAVING COUNT(*) > 1`,
    );
    const dupStock = await client.query(
      `SELECT "barcode", COUNT(*) AS c FROM "StockItem"
       WHERE "barcode" IS NOT NULL GROUP BY "barcode" HAVING COUNT(*) > 1`,
    );
    const invalidVariants = await client.query(
      `SELECT "id", "sku", "barcode" FROM "ProductVariant"
       WHERE "barcode" IS NOT NULL AND "barcode" !~ '^[0-9]{13}$'`,
    );
    const invalidStock = await client.query(
      `SELECT "id", "sku", "barcode" FROM "StockItem"
       WHERE "barcode" IS NOT NULL AND "barcode" !~ '^[0-9]{13}$'`,
    );

    const invalidCheckDigits = [];
    const allBarcodes = await client.query(
      `SELECT "barcode" FROM "ProductVariant" WHERE "barcode" IS NOT NULL
       UNION
       SELECT "barcode" FROM "StockItem" WHERE "barcode" IS NOT NULL`,
    );
    for (const row of allBarcodes.rows) {
      if (!isValidEan13(String(row.barcode))) invalidCheckDigits.push(row.barcode);
    }

    const missingVariants = Number(missingVariantCount.rows[0]?.c ?? 0);
    const missingStock = Number(missingStockCount.rows[0]?.c ?? 0);
    console.log('---');
    console.log(`Assigned variant barcodes: ${assigned}`);
    console.log(`Stock item rows updated with barcode: ${stockUpdated}`);
    console.log(`Stock item rows created: ${stockCreated}`);
    console.log(`Remaining variants missing barcode: ${missingVariants}`);
    console.log(`Remaining stock items missing barcode: ${missingStock}`);
    console.log(`Duplicate variant barcodes: ${dupVariants.rowCount}`);
    console.log(`Duplicate stock item barcodes: ${dupStock.rowCount}`);
    console.log(`Invalid variant barcode format: ${invalidVariants.rowCount}`);
    console.log(`Invalid stock item barcode format: ${invalidStock.rowCount}`);
    console.log(`Invalid check digits: ${invalidCheckDigits.length}`);

    const ok = missingVariants === 0 && missingStock === 0 && dupVariants.rowCount === 0 &&
      dupStock.rowCount === 0 && invalidVariants.rowCount === 0 && invalidStock.rowCount === 0 &&
      invalidCheckDigits.length === 0;
    if (!ok) {
      console.error('VERIFICATION FAILED. Review the counts above before enabling scan.');
      process.exitCode = 1;
    } else {
      console.log('VERIFICATION PASSED.');
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
