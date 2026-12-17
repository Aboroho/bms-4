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
  ['src/features/orders/status-rules.ts', '9fc8444f8e5698e54687dac16b9f4919da52e5de4a602e0b50c5fbb9406036a8'],
  ['src/features/orders/line-service.ts', 'ce1854092f5d1ee95e7cfa9bcfda0db22a8c75ff9402da808fb559d81bde5668'],
  ['src/features/orders/pricing.ts', '80b2429eb93374fec6022efe08f8481c052f0626ed151e33c15bae64316253f7'],
  // This file is pinned at the reviewed PostgreSQL port of the pre-Ecommerce
  // inventory policy; raw SQL is covered by the same whole-file hash as JS logic.
  ['src/features/inventory/service.ts', '938059ee7168c74334aabb06b58a32366bc177de0c50c65f4c35cf08af427f89'],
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
