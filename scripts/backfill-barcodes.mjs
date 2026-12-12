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
 * Requires DATABASE_URL and the barcode migration to be applied.
 */

import { PrismaClient } from '@prisma/client';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';

try { process.loadEnvFile('.env'); } catch { /* env may already be provided */ }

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

function parseDbUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set.');
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
  };
}

function createClient() {
  const db = parseDbUrl();
  const adapter = new PrismaMariaDb({
    host: db.host,
    port: db.port,
    user: db.user,
    password: db.password,
    database: db.database,
    connectionLimit: 2,
    connectTimeout: 10_000,
    acquireTimeout: 20_000,
    timezone: 'Z',
    decimalAsNumber: false,
  });
  return new PrismaClient({ adapter, log: ['error'] });
}

async function main() {
  const prisma = createClient();
  try {
    const variantMissing = await prisma.$queryRawUnsafe(`
      SELECT v.id, v.sku, v.barcode, v.productId, p.title AS productTitle
      FROM ProductVariant v
      JOIN Product p ON p.id = v.productId
      WHERE v.barcode IS NULL OR v.barcode = ''
      ORDER BY v.createdAt ASC, v.id ASC
    `);
    const stockMissing = await prisma.$queryRawUnsafe(`
      SELECT s.id, s.sku, s.variantId, s.barcode
      FROM StockItem s
      WHERE s.barcode IS NULL OR s.barcode = ''
      ORDER BY s.createdAt ASC, s.id ASC
    `);

    console.log(`Variants missing barcode: ${variantMissing.length}`);
    console.log(`Stock items missing barcode: ${stockMissing.length}`);
    console.log(`Mode: ${dryRun ? 'DRY RUN (no changes)' : 'APPLY'}`);

    if (dryRun) {
      console.log('Re-run with --apply to assign barcodes.');
      return;
    }

    let assigned = 0;
    let stockUpdated = 0;
    let stockCreated = 0;

    await prisma.$transaction(async (tx) => {
      // Seed sequence from max existing internal barcode (if any).
      const maxRows = await tx.$queryRawUnsafe(`
        SELECT MAX(CAST(SUBSTRING(barcode, 4, 9) AS UNSIGNED)) AS maxSeq
        FROM (
          SELECT barcode FROM ProductVariant WHERE barcode REGEXP '^${PREFIX}[0-9]{10}$'
          UNION ALL
          SELECT barcode FROM StockItem WHERE barcode REGEXP '^${PREFIX}[0-9]{10}$'
        ) t
      `);
      const maxSeq = Number(maxRows?.[0]?.maxSeq ?? 0) || 0;
      const seqRows = await tx.$queryRawUnsafe(`SELECT counter FROM BarcodeSequence WHERE id = ? LIMIT 1`, SEQUENCE_NAME);
      const currentSeq = seqRows?.[0]?.counter != null ? Number(seqRows[0].counter) : 0;
      const seedSeq = Math.max(currentSeq, maxSeq);
      if (!seqRows?.length) {
        await tx.$executeRawUnsafe(
          `INSERT INTO BarcodeSequence (id, counter) VALUES (?, ?)`,
          SEQUENCE_NAME,
          seedSeq,
        );
      } else if (seedSeq !== currentSeq) {
        await tx.$executeRawUnsafe(`UPDATE BarcodeSequence SET counter = ? WHERE id = ?`, seedSeq, SEQUENCE_NAME);
      }

      async function nextBarcode() {
        // Try until we find a barcode not present in either table.
        for (let i = 0; i < 50; i += 1) {
          await tx.$executeRawUnsafe(
            `UPDATE BarcodeSequence SET counter = LAST_INSERT_ID(counter + 1) WHERE id = ?`,
            SEQUENCE_NAME,
          );
          const rows = await tx.$queryRawUnsafe(`SELECT LAST_INSERT_ID() AS counter`);
          const counter = Number(rows?.[0]?.counter);
          if (!Number.isInteger(counter) || counter < 1 || counter > MAX_SEQUENCE) {
            throw new Error('Barcode range exhausted');
          }
          const barcode = barcodeFromCounter(counter);
          const existingVariant = await tx.$queryRawUnsafe(
            `SELECT id FROM ProductVariant WHERE barcode = ? LIMIT 1`,
            barcode,
          );
          const existingStock = await tx.$queryRawUnsafe(
            `SELECT id FROM StockItem WHERE barcode = ? LIMIT 1`,
            barcode,
          );
          if ((!existingVariant || existingVariant.length === 0) && (!existingStock || existingStock.length === 0)) {
            return barcode;
          }
        }
        throw new Error('Could not allocate a unique barcode (sequence may be behind existing data).');
      }

      for (const row of variantMissing) {
        const barcode = await nextBarcode();
        const updated = await tx.$executeRawUnsafe(
          `UPDATE ProductVariant SET barcode = ? WHERE id = ? AND (barcode IS NULL OR barcode = '')`,
          barcode,
          row.id,
        );
        // Prisma returns count for executeRawUnsafe on MySQL; handle both shapes.
        const updatedCount = typeof updated === 'number' ? updated : Number(updated?.count ?? 0);
        if (updatedCount > 0) {
          assigned += 1;
          const updatedStock = await tx.$executeRawUnsafe(
            `UPDATE StockItem SET barcode = ? WHERE variantId = ? AND (barcode IS NULL OR barcode = '')`,
            barcode,
            row.id,
          );
          const updatedStockCount = typeof updatedStock === 'number' ? updatedStock : Number(updatedStock?.count ?? 0);
          stockUpdated += updatedStockCount;
          console.log(`assigned ${barcode} -> variant ${row.sku} (${row.productTitle})`);
        }
      }

      // Sync stock items for variants that already have a barcode.
      const variantRows = await tx.$queryRawUnsafe(`
        SELECT id, barcode FROM ProductVariant WHERE barcode IS NOT NULL AND barcode <> ''
      `);
      for (const v of variantRows) {
        const result = await tx.$executeRawUnsafe(
          `UPDATE StockItem SET barcode = ? WHERE variantId = ? AND (barcode IS NULL OR barcode = '')`,
          v.barcode,
          v.id,
        );
        const n = typeof result === 'number' ? result : Number(result?.count ?? 0);
        stockUpdated += n;
      }

      // Stock items that still have no barcode (no variant link or variant had no barcode before but does now).
      const remainingStock = await tx.$queryRawUnsafe(`
        SELECT s.id, s.sku, s.variantId FROM StockItem s
        WHERE s.barcode IS NULL OR s.barcode = ''
        ORDER BY s.createdAt ASC, s.id ASC
      `);
      for (const row of remainingStock) {
        if (row.variantId) {
          const vRows = await tx.$queryRawUnsafe(
            `SELECT barcode FROM ProductVariant WHERE id = ? LIMIT 1`,
            row.variantId,
          );
          const vBarcode = vRows?.[0]?.barcode;
          if (vBarcode) {
            await tx.$executeRawUnsafe(`UPDATE StockItem SET barcode = ? WHERE id = ? AND (barcode IS NULL OR barcode = '')`, vBarcode, row.id);
            stockUpdated += 1;
            continue;
          }
        }
        const barcode = await nextBarcode();
        await tx.$executeRawUnsafe(
          `UPDATE StockItem SET barcode = ? WHERE id = ? AND (barcode IS NULL OR barcode = '')`,
          barcode,
          row.id,
        );
        stockUpdated += 1;
        console.log(`assigned ${barcode} -> stock item ${row.sku}`);
      }

      // Create missing StockItem rows for barcoded variants.
      const missingStockRows = await tx.$queryRawUnsafe(`
        SELECT v.id AS variantId, v.sku, v.barcode, v.label, v.sellingPrice, v.discountPrice, v.imageUrl,
               p.id AS productId, p.title AS productTitle, p.sellingPrice AS productSellingPrice, p.primaryImage
        FROM ProductVariant v
        JOIN Product p ON p.id = v.productId
        LEFT JOIN StockItem s ON s.variantId = v.id
        WHERE v.barcode IS NOT NULL AND v.barcode <> '' AND s.id IS NULL
      `);
      for (const row of missingStockRows) {
        const id = `si_${row.variantId}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO StockItem (id, sku, barcode, productId, variantId, title, variantLabel, listPrice, sellingPrice, discountPrice, imageUrl, isActive, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW(3), NOW(3))
           ON DUPLICATE KEY UPDATE barcode = IF(StockItem.barcode IS NULL OR StockItem.barcode = '', VALUES(barcode), StockItem.barcode)`,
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
        );
        stockCreated += 1;
        console.log(`created stock item for variant ${row.sku} (${row.barcode})`);
      }
    }, { timeout: 120_000, maxWait: 20_000 });

    // Verification
    const [missingVariantCount] = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS c FROM ProductVariant WHERE barcode IS NULL OR barcode = ''`,
    );
    const [missingStockCount] = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS c FROM StockItem WHERE barcode IS NULL OR barcode = ''`,
    );
    const dupVariants = await prisma.$queryRawUnsafe(`
      SELECT barcode, COUNT(*) AS c FROM ProductVariant WHERE barcode IS NOT NULL GROUP BY barcode HAVING c > 1
    `);
    const dupStock = await prisma.$queryRawUnsafe(`
      SELECT barcode, COUNT(*) AS c FROM StockItem WHERE barcode IS NOT NULL GROUP BY barcode HAVING c > 1
    `);
    const invalidVariants = await prisma.$queryRawUnsafe(`
      SELECT id, sku, barcode FROM ProductVariant WHERE barcode IS NOT NULL AND (barcode NOT REGEXP '^[0-9]{13}$')
    `);
    const invalidStock = await prisma.$queryRawUnsafe(`
      SELECT id, sku, barcode FROM StockItem WHERE barcode IS NOT NULL AND (barcode NOT REGEXP '^[0-9]{13}$')
    `);

    const invalidCheckDigits = [];
    const allBarcodes = await prisma.$queryRawUnsafe(`
      SELECT barcode FROM ProductVariant WHERE barcode IS NOT NULL
      UNION
      SELECT barcode FROM StockItem WHERE barcode IS NOT NULL
    `);
    for (const row of allBarcodes) {
      if (!isValidEan13(String(row.barcode))) invalidCheckDigits.push(row.barcode);
    }

    console.log('---');
    console.log(`Assigned variant barcodes: ${assigned}`);
    console.log(`Stock item rows updated with barcode: ${stockUpdated}`);
    console.log(`Stock item rows created: ${stockCreated}`);
    console.log(`Remaining variants missing barcode: ${Number(missingVariantCount.c)}`);
    console.log(`Remaining stock items missing barcode: ${Number(missingStockCount.c)}`);
    console.log(`Duplicate variant barcodes: ${dupVariants.length}`);
    console.log(`Duplicate stock item barcodes: ${dupStock.length}`);
    console.log(`Invalid variant barcode format: ${invalidVariants.length}`);
    console.log(`Invalid stock item barcode format: ${invalidStock.length}`);
    console.log(`Invalid check digits: ${invalidCheckDigits.length}`);

    const ok =
      Number(missingVariantCount.c) === 0 &&
      Number(missingStockCount.c) === 0 &&
      dupVariants.length === 0 &&
      dupStock.length === 0 &&
      invalidVariants.length === 0 &&
      invalidStock.length === 0 &&
      invalidCheckDigits.length === 0;

    if (!ok) {
      console.error('VERIFICATION FAILED. Review the counts above before enabling scan.');
      process.exitCode = 1;
    } else {
      console.log('VERIFICATION PASSED.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
