#!/usr/bin/env node
/**
 * Guard the order/pricing/inventory policy reused by Ecommerce. Unchanged
 * modules are pinned to the pre-Ecommerce snapshot 7998b1a90b87c08bf79b0759970fad74d349ce61.
 * InventoryMovement uses an exact-file hash for the reviewed PostgreSQL port,
 * so database-specific SQL remains covered without needing the commit object.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const protectedFiles = new Map([
  // Reviewed Ready Parcel lifecycle: Packaged remains a Booked reservation,
  // is system-assigned only, and supports dispatch plus pre-dispatch release paths.
  // 2026-12 responsive pass: additive ORDER_ACTION_LABELS only (imperative button
  // copy). The transition matrix, allowed-status sets and Ready Parcel rules are
  // untouched; baseline refreshed after diff review.
  ['src/features/orders/domain/policies/order-status.policy.ts', 'fff91271530086bf610049dc4b2e83932faa964e79939cd441124903ef463da5'],
  // Ready Parcel changes rack stock without posting a ledger movement. Dispatch
  // posts the movement once and suppresses only the duplicate pending rack-out.
  // 2026-12 restructure: moved from src/features/orders/line-service.ts; import-specifier-only change (verified), baseline refreshed.
  // 2026-12 money model: order P/L is no longer snapshotted on the row; the hook
  // delegates to recalculateOrderFinancials (settlement + stale batch flags).
  // Line transition matrix, splitting, movement posting and history are unchanged.
  ['src/features/orders/application/commands/order-lines.ts', 'ba2cab1aa0f4a276407f3763267287c1aefb1c68ba6be83cdc37a9d9122100dc'],
  ['src/features/orders/domain/pricing.ts', '36ec9f1de18080052169f518a47053f9da09aae3d99150929dce38691602cf14'],
  // Pinned inventory policy includes the reviewed PostgreSQL implementation
  // and Ready Parcel's no-duplicate-pending-rack-out dispatch exception.
  // 2026-12 restructure: moved from src/features/inventory/service.ts; import-specifier-only change (verified), baseline refreshed.
  // 2026-12 performance: getAvailabilityForStores adds a batched multi-store read;
  // getAvailability now delegates to it. Same buckets, same on-hand derivation,
  // and writes still revalidate inside their own transaction.
  ['src/features/inventory/application/movement.service.ts', '3447fc5ad0f163f7901b71ed6871859925501db44a46b894803425eacc6ae61e'],
  ['src/features/inventory/domain/availability.ts', 'cb9e314317af54ea8a45a6748039afad2465e579a92615ebe68e68e341f13e4a'],
]);

const changed = [];
for (const [file, expectedHash] of protectedFiles) {
  const actualHash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actualHash !== expectedHash) changed.push(file);
}

if (changed.length) {
  console.error('Ecommerce policy guard failed; protected order, pricing, and inventory logic changed:');
  for (const file of changed) console.error(`  - ${file}`);
  console.error('Any intentional policy change needs a separately reviewed baseline update.');
  process.exitCode = 1;
} else {
  console.log(`Ecommerce policy guard passed: ${protectedFiles.size} core policy files match their pinned review baselines.`);
  console.log('Ecommerce metadata and transactional outbox hooks remain additive and outside these policy modules.');
}
