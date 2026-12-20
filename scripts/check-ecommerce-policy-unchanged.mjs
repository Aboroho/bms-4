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
  ['src/features/orders/status-rules.ts', '9ff2b3b9da7bcc689ebfd6df96070289e3461528e4c7180e000de0ea5bd92cd3'],
  // Ready Parcel changes rack stock without posting a ledger movement. Dispatch
  // posts the movement once and suppresses only the duplicate pending rack-out.
  // Baseline also includes the additive order-profit select for linked exchange
  // item costs; no line transition, reservation, or inventory policy changed.
  ['src/features/orders/line-service.ts', 'd31273088303272d9ba5946924e3031a5d0a96021ccc4b860751dc886cc55d54'],
  ['src/features/orders/pricing.ts', '80b2429eb93374fec6022efe08f8481c052f0626ed151e33c15bae64316253f7'],
  // Pinned inventory policy includes the reviewed PostgreSQL implementation
  // and Ready Parcel's no-duplicate-pending-rack-out dispatch exception.
  ['src/features/inventory/service.ts', 'aec8d4c87b8a44acb5e596623454f043a96afceb714639d1cd0b865a4d899646'],
  ['src/features/inventory/availability.ts', 'cb9e314317af54ea8a45a6748039afad2465e579a92615ebe68e68e341f13e4a'],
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
