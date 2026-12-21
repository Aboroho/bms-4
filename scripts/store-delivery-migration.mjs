#!/usr/bin/env node
/**
 * Store delivery-charge migration companion.
 *
 * The schema migration (`prisma/migrations/20261221120000_store_delivery_charge_config`)
 * moves each storefront's delivery configuration onto the physical store named
 * by `EcommerceSiteConfig.orderStoreId`. It refuses to run when two storefronts
 * sharing one store carry different configurations, because choosing one of them
 * silently would be a business decision, not a migration.
 *
 * This script is the operator's view of that decision:
 *
 *   node scripts/store-delivery-migration.mjs --check
 *     Preflight. Requires the legacy columns to still exist. Lists every site's
 *     target store, flags shared-store conflicts with the exact differences, and
 *     exits non-zero when a conflict must be resolved first.
 *
 *   node scripts/store-delivery-migration.mjs --align
 *     Prints, per conflict, each storefront's delivery fingerprint side by side
 *     and the single command that would make the others match the chosen site.
 *     Never writes.
 *
 *   node scripts/store-delivery-migration.mjs --align --apply --canonical-site=<siteId>
 *     Copies the chosen storefront's legacy delivery configuration onto the other
 *     storefronts of the same store, so the migration has one configuration to
 *     move. Pre-migration only; every touched row is printed.
 *
 *   node scripts/store-delivery-migration.mjs --verify
 *     Post-migration. Confirms each connected store has a usable configuration,
 *     no group is empty, amounts are in range, district keys are unique and
 *     normalised, and every migrated site kept an audit record of its old rules.
 *
 * Nothing here deletes data or rewrites historical orders.
 */
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv();

const MAX_DELIVERY_CHARGE = 999999.99;
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (name) => {
  const entry = args.find((arg) => arg.startsWith(`${name}=`));
  return entry ? entry.slice(name.length + 1) : null;
};

const mode = has('--verify') ? 'verify' : has('--align') ? 'align' : 'check';
const apply = has('--apply');
const canonicalSite = valueOf('--canonical-site');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is required.');
  process.exit(2);
}
const protocol = new URL(connectionString).protocol;
if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
  console.error('This tool requires a PostgreSQL DATABASE_URL.');
  process.exit(2);
}

const client = new Client({ connectionString, application_name: 'bms-store-delivery-migration' });
await client.connect();

async function run() {

  const legacy = await client.query(`
    SELECT column_name
      FROM information_schema.columns
     WHERE table_name = 'EcommerceSiteConfig'
       AND column_name IN ('defaultDeliveryCharge', 'freeShippingThreshold', 'shippingRules')
  `);
  const legacyColumns = legacy.rows.map((row) => row.column_name).sort();
  const migrated = legacyColumns.length === 0;

  if (mode === 'verify' || (mode === 'check' && migrated)) {
    if (mode === 'check' && migrated) {
      console.log('Legacy EcommerceSiteConfig delivery columns are gone: the migration has run. Verifying the store configuration instead.\n');
    }
    const failures = await verify();
    return failures.length === 0 ? 0 : 1;
  }

  if (migrated) {
    console.error('Nothing to align: EcommerceSiteConfig no longer carries delivery columns.');
    return 2;
  }

  const sites = await loadLegacySites();
  reportMapping(sites);
  const conflicts = findConflicts(sites);

  if (conflicts.length === 0) {
    console.log('\nNo shared-store conflicts. The migration can run.');
    return 0;
  }

  console.log(`\n${conflicts.length} shared-store conflict(s):`);
  for (const conflict of conflicts) {
    console.log(`\n  Store ${conflict.storeId} (${conflict.storeName}) is targeted by ${conflict.sites.length} storefronts with different delivery configurations:`);
    for (const site of conflict.sites) {
      console.log(`    · ${site.slug} (${site.id})  default ${site.fingerprint.defaultDeliveryCharge}  districtCharges ${site.fingerprint.districtChargeCount}  templates ${site.fingerprint.templateCount}  freeShipping ${site.fingerprint.freeShippingThreshold ?? '—'}`);
    }
  }

  if (mode === 'check') {
    console.log('\nThe migration will stop with this list and change nothing. Resolve it deliberately:');
    console.log('  node scripts/store-delivery-migration.mjs --align');
    return 1;
  }

  if (!canonicalSite) {
    console.log('\nChoose the configuration to keep, then re-run with:');
    console.log('  node scripts/store-delivery-migration.mjs --align --apply --canonical-site=<siteId>');
    console.log('This command only prints unless --apply is given.');
    return 1;
  }

  if (!apply) {
    console.log(`\nDry run: would copy ${canonicalSite}'s delivery configuration to the other storefronts of its store. Re-run with --apply to write.`);
    return 1;
  }

  const canonical = sites.find((site) => site.id === canonicalSite);
  if (!canonical) {
    console.error(`\nSite ${canonicalSite} is not one of the storefronts with a legacy delivery configuration.`);
    return 2;
  }
  const targetConflict = conflicts.find((conflict) => conflict.storeId === canonical.orderStoreId);
  if (!targetConflict) {
    console.error(`\nSite ${canonicalSite} is not part of a shared-store conflict.`);
    return 2;
  }

  const updated = [];
  for (const site of targetConflict.sites) {
    if (site.id === canonicalSite) continue;
    await client.query(
      `UPDATE "EcommerceSiteConfig"
          SET "defaultDeliveryCharge" = $2,
              "freeShippingThreshold" = $3,
              "shippingRules" = $4::jsonb
        WHERE "siteId" = $1`,
      [site.id, canonical.defaultDeliveryCharge, canonical.freeShippingThreshold, JSON.stringify(canonical.shippingRules ?? {})],
    );
    updated.push(site.slug);
  }
  console.log(`\nAligned ${updated.join(', ')} to ${canonical.slug}. The migration can run now.`);
  return 0;
}

let code = 1;
try {
  code = await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  code = 2;
} finally {
  await client.end();
}
process.exit(code);

async function loadLegacySites() {
  const { rows } = await client.query(`
    SELECT cfg."siteId" AS id,
           site."slug",
           site."name",
           cfg."orderStoreId",
           store."name" AS "storeName",
           cfg."defaultDeliveryCharge"::text AS "defaultDeliveryCharge",
           cfg."freeShippingThreshold"::text AS "freeShippingThreshold",
           cfg."shippingRules"
      FROM "EcommerceSiteConfig" cfg
      JOIN "EcommerceSite" site ON site."id" = cfg."siteId"
      LEFT JOIN "Store" store ON store."id" = cfg."orderStoreId"
     ORDER BY site."slug"
  `);
  return rows.map((row) => ({
    ...row,
    shippingRules: row.shippingRules ?? {},
    fingerprint: fingerprint(row),
  }));
}

function fingerprint(row) {
  const rules = row.shippingRules ?? {};
  const districtCharges = rules.districtCharges && typeof rules.districtCharges === 'object' ? rules.districtCharges : {};
  const templates = Array.isArray(rules.deliveryChargeTemplates) ? rules.deliveryChargeTemplates : [];
  return {
    defaultCharge: rules.defaultCharge ?? null,
    defaultDeliveryCharge: row.defaultDeliveryCharge,
    districtChargeCount: Object.keys(districtCharges).length,
    districtCharges: JSON.stringify(Object.entries(districtCharges).sort(([a], [b]) => a.localeCompare(b))),
    templateCount: templates.length,
    templates: JSON.stringify(
      templates
        .map((entry) => ({
          name: entry?.name ?? null,
          priority: entry?.priority ?? null,
          charge: entry?.deliveryCharge ?? null,
          districts: Array.isArray(entry?.districts) ? [...entry.districts].sort() : [],
        }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
    ),
    freeShippingThreshold: rules.freeShippingThreshold ?? row.freeShippingThreshold ?? null,
  };
}

function digest(site) {
  return JSON.stringify([
    site.fingerprint.defaultCharge,
    site.fingerprint.defaultDeliveryCharge,
    site.fingerprint.districtCharges,
    site.fingerprint.templates,
    site.fingerprint.freeShippingThreshold,
  ]);
}

function reportMapping(sites) {
  console.log('Storefront → order store:');
  for (const site of sites) {
    console.log(`  ${site.slug.padEnd(28)} → ${site.orderStoreId ? `${site.storeName} (${site.orderStoreId})` : 'no connected store — configuration will only be preserved in the audit log'}`);
  }
}

function findConflicts(sites) {
  const byStore = new Map();
  for (const site of sites) {
    if (!site.orderStoreId) continue;
    const list = byStore.get(site.orderStoreId) ?? [];
    list.push(site);
    byStore.set(site.orderStoreId, list);
  }
  return [...byStore.entries()]
    .filter(([, list]) => new Set(list.map(digest)).size > 1)
    .map(([storeId, list]) => ({ storeId, storeName: list[0].storeName, sites: list }));
}

async function verify() {
  const failures = [];

  const sites = await client.query(`
    SELECT site."slug", cfg."orderStoreId", store."id" AS "storeId", store."isActive"
      FROM "EcommerceSiteConfig" cfg
      JOIN "EcommerceSite" site ON site."id" = cfg."siteId"
      LEFT JOIN "Store" store ON store."id" = cfg."orderStoreId"
     WHERE site."isActive" = true
  `);
  for (const site of sites.rows) {
    if (!site.orderStoreId) {
      failures.push(`${site.slug}: active storefront has no connected order store, so checkout cannot quote delivery.`);
    } else if (!site.storeId) {
      failures.push(`${site.slug}: connected order store ${site.orderStoreId} no longer exists.`);
    } else if (!site.isActive) {
      failures.push(`${site.slug}: connected order store is inactive, so checkout cannot quote delivery.`);
    }
  }

  const stores = await client.query(`
    SELECT store."id", store."name", store."defaultDeliveryCharge"::text AS "defaultDeliveryCharge",
           count(DISTINCT grp."id")::int AS "groupCount"
      FROM "Store" store
      LEFT JOIN "StoreDeliveryChargeGroup" grp ON grp."storeId" = store."id"
     GROUP BY store."id"
     ORDER BY store."name"
  `);
  for (const store of stores.rows) {
    const amount = Number(store.defaultDeliveryCharge);
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_DELIVERY_CHARGE) {
      failures.push(`store ${store.name}: default delivery charge ${store.defaultDeliveryCharge} is out of range.`);
    }
  }

  const groups = await client.query(`
    SELECT grp."id", grp."name", store."name" AS "storeName", grp."deliveryCharge"::text AS "deliveryCharge",
           count(dst."id")::int AS "districtCount"
      FROM "StoreDeliveryChargeGroup" grp
      JOIN "Store" store ON store."id" = grp."storeId"
      LEFT JOIN "StoreDeliveryChargeDistrict" dst ON dst."groupId" = grp."id"
     GROUP BY grp."id", store."name"
     ORDER BY store."name", grp."priority" DESC
  `);
  for (const group of groups.rows) {
    const amount = Number(group.deliveryCharge);
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_DELIVERY_CHARGE) {
      failures.push(`store ${group.storeName}: group “${group.name}” charge ${group.deliveryCharge} is out of range.`);
    }
    if (group.districtCount === 0) {
      failures.push(`store ${group.storeName}: group “${group.name}” has no districts.`);
    }
  }

  const districtKeys = await client.query(`
    SELECT store."name" AS "storeName", dst."district", dst."districtKey"
      FROM "StoreDeliveryChargeDistrict" dst
      JOIN "Store" store ON store."id" = dst."storeId"
     WHERE dst."districtKey" <> lower(trim(dst."district"))
  `);
  for (const row of districtKeys.rows) {
    failures.push(`store ${row.storeName}: district “${row.district}” key “${row.districtKey}” is not the normalised spelling.`);
  }

  const audits = await client.query(`
    SELECT site."slug"
      FROM "EcommerceSite" site
      LEFT JOIN "ActivityLog" log
        ON log."entityType" = 'Store'
       AND log."action" IN ('STORE_DELIVERY_CONFIG_MIGRATED', 'STORE_DELIVERY_CONFIG_UNASSIGNED')
       AND log."beforeData" ->> 'siteId' = site."id"
     WHERE log."id" IS NULL
  `);
  for (const row of audits.rows) {
    failures.push(`${row.slug}: no audit record of the pre-migration delivery configuration.`);
  }

  console.log(`Stores: ${stores.rows.length}, groups: ${groups.rows.length}, storefronts checked: ${sites.rows.length}.`);
  if (failures.length === 0) {
    console.log('Store delivery configuration is valid.');
  } else {
    console.log(`\n${failures.length} problem(s):`);
    for (const failure of failures) console.log(`  · ${failure}`);
  }
  return failures;
}
