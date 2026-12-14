# Order & Inventory Policy — Audit and Classification

Audit performed before any edit. Policy sections in parentheses.

## Verdict in one line

`ac09c4d` already migrated the **policy data model, services and tests** to the
new policy, and it is correct. What was never migrated is the **application
layer above it** — `src/app/**`, and the old UI/read services in
`src/features/{orders,returns,courier,inventory,purchases,catalogue,
payments,reports,pos,suppliers,customers,search}/`. Those still target the
pre-`ac09c4d` schema (`Order.internalStatus`, `StockItem`, `courierPayment`,
`SettlementStatus`, `TransferStatus.IN_TRANSIT`, …), which is why the tree has
1793 type errors.

## Inventory model (§5)

| Area | State | Decision |
|---|---|---|
| `InventoryBucket` enum (10 buckets) | Matches §5.1 exactly, incl. 3 business-wide | **Keep** |
| `BusinessBalance` / `StoreBalance` split | Matches §5.2 uniqueness rules | **Keep** |
| `InventoryMovement` ledger fields | Has all §5.2 fields | **Keep** |
| `postMovements` / `reverseMovements` | Single chokepoint; atomic; locks; no negative source | **Keep** |
| `reconcileInventory` (§5.3) | Correct, covers both projections | **Keep + expose** (currently unreachable) |
| `InventoryStockBalance` model (single-table, old) | Gone from schema | n/a |

## Variant cost (§6)

| Area | State | Decision |
|---|---|---|
| `ProductVariant.purchaseCost` | Variant-level, not per store | **Keep** |
| Purchase line `unitCost` | Historical only; receiving never writes variant cost | **Keep** |

## Line-item status (§7)

| Area | State | Decision |
|---|---|---|
| `line-policy.ts` transition matrix | **Exactly** matches §7.2, all 14 statuses | **Keep** (authority) |
| Exceptional transitions | Gated by `orders.status.override` + reason, still post movements | **Keep** |
| Partial split (`splitLine`) | Preserves order/variant/pricing, splits money proportionally | **Keep** |
| `status.ts` / `status-rules.ts` | Old 3-dimensional model (`OrderInternalStatus`, `SettlementStatus`) | **Delete** |

## Reservation and derivation (§8)

| Area | State | Decision |
|---|---|---|
| Whole-order pre-order when any line short | Implemented in `createOrder` | **Keep** |
| `TRANSITION_MOVEMENTS` bucket table | Matches §8.1 + §9 movement tables | **Keep** |
| `order-derivation.ts` | Matches §8.2, quantity-based, specific before general | **Keep** |
| `DRAFT` status | Not in §7.1/§8.2 (policy defines 14 line statuses) | **Remove** |
| Order `version` / `internalStatus` | Old model | **Remove** (schema) |

## Returns & exchanges (§9)

| Area | State | Decision |
|---|---|---|
| `return-delivery` transitions | Via line transitions only, no separate return doc | **Keep** |
| `exchange-service.ts` | Atomic linked order, restores to Delivered on cancel | **Keep** |
| Return **request** models/services | Checked: none in schema | n/a |

## Purchases (§10)

| Area | State | Decision |
|---|---|---|
| `purchase-service.ts` | NULL→IN_AIR, IN_AIR→store ON_HAND, IN_AIR→LOST_IN_AIR; invariant; idempotent | **Keep** |

## Transfers (§11)

| Area | State | Decision |
|---|---|---|
| `transfer-service.ts` | Immediate paired movements, POSTED/REVERSED, no workflow | **Keep** |

## Adjustments (§12)

| Area | State | Decision |
|---|---|---|
| `adjustment-service.ts` + `buckets.ts` presets | Null/On hand/Damaged only; drafts; reversal+replacement | **Keep** |

## Courier (§13)

| Area | State | Decision |
|---|---|---|
| `courier-service.ts` | Booking sets READY_TO_DISPATCH; webhooks write `courierStatus` only | **Keep** |
| Webhook idempotency / out-of-order handling | Present and tested | **Keep** |

## Permissions (§14)

| Area | State | Decision |
|---|---|---|
| `src/lib/permissions` | Every §14 requirement present | **Keep** |
| Seeded roles | Administrator, Store Manager, Order Staff | **Keep** |

## Application layer (the actual work)

| Area | State | Decision |
|---|---|---|
| `src/app/**` (all dashboard pages) | Target old schema | **Rebuild** on new services |
| `features/orders/service.ts` (127 KB) | Legacy read model | **Delete** → `order-service.ts` |
| `features/orders/line-allocation-service.ts` | Legacy allocation | **Delete** |
| `features/orders/bulk.ts` | Legacy bulk actions | **Delete** |
| `features/payments/**` | No tables exist (`courierPayment` gone) | **Delete** |
| `features/reports/**` | Reads old statuses/buckets; no requirement in policy | **Delete** |
| `features/pos/**` (price tags, invoice) | Old-model types; see note | **Keep files; repair only what policy broke** |
| `features/search/**`, `suppliers/**`, `customers/**` | Old-model types | **Repair minimally** |
| `src/lib/api/v1/*` | Wraps legacy services | **Rebuild** on new services |

## Note on price-tag / invoice printing

These are **not** policy modules and must not be deleted. They fail only because
they import `StockItem`/legacy order types. They are repaired to the new model
(variant + barcode) — the smallest change that keeps them working.

## Test files (must be updated only where they assert old policy)

`tests/unit/*` and `tests/integration/*` already target the new policy and are
green at `28a4215`. Any test that asserts a removed concept is updated; none are
deleted to make the suite pass.

## Execution plan (derived from the audit)

### Step 1 — legacy policy code (delete)

| Path | Why it contradicts the policy |
|---|---|
| `features/orders/service.ts` | Old read model: `internalStatus`, `settlementStatus`, `StockItem` |
| `features/orders/status.ts`, `status-rules.ts` | The replaced 3-dimensional status model |
| `features/orders/bulk.ts` | Operates on `internalStatus` + settlement |
| `features/orders/line-allocation-service.ts` | Old per-stock-item allocation; superseded by the bucket ledger |
| `features/orders/line-editor.ts` / `line-actions.ts` | Old line mutation path, bypasses the transition service |
| `features/payments/**` | Courier settlement; no tables exist in the new schema |
| `features/reports/**` | Reads removed statuses/buckets; no policy requirement |
| `features/search/**` | Searches removed entities |
| `app/(dashboard)/payments/**`, `reports/**`, `search/**` | Same |
| `app/(dashboard)/overview/**` | Dashboard reads settlement + `internalStatus` |
| `app/(dashboard)/products/{new,[id]/edit}`, `orders/[id]/edit`, `controls/[id]/edit`, `purchases/[id]/edit` | Old-model edit screens |
| `app/api/v1/*` | Wraps the deleted legacy services |

### Step 2 — policy UI (rebuild on the new services)

orders (list/new/detail), returns (Return & Delivery), inventory (stock,
variant movements, adjustments), transfers, purchases (list/new/detail/receive),
settings/courier, print invoice — all reading `order-service`, `transition-service`,
`order-derivation`, `balance-service`, `transfer-service`, `adjustment-service`,
`purchase-service`, `exchange-service`, `courier-service`.

### Step 3 — preserved non-policy features (minimal fix only)

| Path | Fix required |
|---|---|
| `app/(dashboard)/customers/**` | Rename `internalStatus` → `derivedStatus`, `store` → `storeId` relation |
| `app/(dashboard)/products/**` (list/detail) | `StockItem` → `ProductVariant` |
| `app/(dashboard)/admin/**`, `activity`, `notifications`, `profile`, `settings/{general,catalog}` | Verify; fix only if broken by the policy |
| `price-tags`, `print invoice` | `StockItem` → `ProductVariant`; barcode now on the variant |
| `features/{customers,suppliers,admin,settings,auth,pos,catalogue}` | Same minimal repairs |

### Step 4 — verification

typecheck → lint → build → unit + integration tests on a freshly reset
database → manual walk of every rebuilt flow → confirm no legacy terms remain
(`internalStatus`, `settlementStatus`, `StockItem`, `courierPayment`,
`IN_TRANSIT` transfer) anywhere in `src/`.
