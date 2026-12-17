#!/usr/bin/env node
/**
 * Guard the order/pricing/inventory policy reused by Ecommerce. The pinned
 * SHA-256 values were recorded from the pre-Ecommerce branch snapshot
 * 7998b1a90b87c08bf79b0759970fad74d349ce61, so this also works in shallow CI
 * checkouts without needing that commit object locally.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const protectedFiles = new Map([
  ['src/features/orders/status-rules.ts', '9fc8444f8e5698e54687dac16b9f4919da52e5de4a602e0b50c5fbb9406036a8'],
  ['src/features/orders/line-service.ts', 'ce1854092f5d1ee95e7cfa9bcfda0db22a8c75ff9402da808fb559d81bde5668'],
  ['src/features/orders/pricing.ts', '80b2429eb93374fec6022efe08f8481c052f0626ed151e33c15bae64316253f7'],
  ['src/features/inventory/service.ts', '933f1c81e060b16780548a5fa1f62100c71a4877186f0a65415bc8d7cafa1c17'],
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
  console.log(`Ecommerce policy guard passed: ${protectedFiles.size} core policy files match the pinned pre-Ecommerce baseline.`);
  console.log('Ecommerce metadata and transactional outbox hooks remain additive and outside these policy modules.');
}
