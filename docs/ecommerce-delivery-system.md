# Delivery charges: store-owned rules

Delivery pricing has one owner: the physical **store**. A store holds one default charge plus any number of named district groups, and both normal order entry and every storefront call the same pure calculator. A storefront does not have delivery settings of its own; it inherits the rates of the store selected as its `EcommerceSiteConfig.orderStoreId`.

This document covers pricing and address validation only. It does not add a courier integration, book a carrier or change courier/accounting behaviour: after an order exists, the existing BMS order, courier and settlement workflow is authoritative.

## Where the configuration lives

| Table | Holds |
|---|---|
| `Store.defaultDeliveryCharge` | The store's fallback charge, used for every district no group covers. |
| `StoreDeliveryChargeGroup` | One named group per store: `name`, `priority` (1–10000), `deliveryCharge`. Unique `(storeId, priority)` and unique `(storeId, name)`. |
| `StoreDeliveryChargeDistrict` | District assignment: one row per `(storeId, districtKey)`, with `groupId`, the official `district` spelling and its normalised `districtKey`. |

Normalised rows — not a JSON blob — so a district can be assigned, moved and validated relationally. Historical `Order.deliveryCharge` values are never recomputed: an order keeps the amount it was created with, whatever the store's rules become later.

`EcommerceSiteConfig` no longer carries `defaultDeliveryCharge`, `freeShippingThreshold` or `shippingRules`. It keeps `orderStoreId` (and the site↔store association in `EcommerceSiteStore`), which is how a storefront resolves the store that owns its delivery rates.

## The one calculator

`src/features/store-delivery/domain/store-delivery.policy.ts` is a pure module (no Prisma, no React, no I/O) and is the only implementation of the rule. Its consumers are the Ecommerce quote/placement path and the dashboard order form; neither re-implements matching.

Resolution for a store and a district:

1. Canonicalise the district (official Bangladesh spelling, case-insensitive key).
2. Find the group assigned to that district. Priorities are unique per store and a district belongs to exactly one group, so the winner is unique; the calculator still sorts totally (priority desc → name → id) so a hand-edited database can never produce two different answers.
3. If no group matches — including when no district was supplied — use the store's `defaultDeliveryCharge`.
4. If the store is missing, inactive, unassociated with the storefront, or its stored amounts are invalid, return a structured `DELIVERY_CONFIGURATION` error with a `reason` of `NO_ORDER_STORE`, `STORE_NOT_ASSOCIATED`, `STORE_INACTIVE` or `INVALID_CONFIGURATION`. There is no global fallback and no borrowing another store's rates.

Amounts are non-negative decimals with two places, capped at `999999.99`. A group carries at most 64 districts; a store at most 100 groups. There is no free-shipping threshold: the old site-level threshold has no store equivalent, and the migration keeps its value in the audit record rather than inventing a new rule.

Duplicate policy is enforced twice: the application names the owning group when a district is assigned twice, and unique indexes on `(storeId, districtKey)` and `(storeId, priority)` make the invariant hold at the database level.

## Store management UI

- `/order/delivery_charge` lists every store with its default charge, group count and the storefronts that inherit it (moved from `/settings/delivery`, which now redirects).
- `/order/delivery_charge/[storeId]` edits one store: the default charge, the priority-ordered groups, a searchable multi-district assignment, and a preview of every supported district at the saved rates (moved from `/settings/delivery/[storeId]`, which now redirects).
- Priority changes use labelled **Up/Down** buttons (no drag), so they work from a keyboard, a screen reader and a phone. The same priority can also be typed in the edit dialog.
- Every write goes through a server command (`create/update/delete/moveStoreDeliveryGroup`, `updateStoreDefaultDeliveryCharge`) inside a transaction, gated by the existing `settings.manage` permission and recorded in `ActivityLog` with before/after snapshots. No new permission was introduced.
- Saved changes invalidate the `ecommercePublicConfig` cache domain and revalidate `/order/delivery_charge*`, `/settings/delivery*` (the redirects), `/orders/new` and `/ecommerce` (the site directory and its site dashboards).

## Normal order creation

The order form receives the delivery configuration of the stores the user can sell from (`listStoreDeliveryConfigs`, one query) and calls the shared calculator as the store or district changes:

- The field is **read-only by default** and shows the calculated amount plus its source ("Calculated from Main Showroom for Bogura").
- A user holding `orders.edit_price` may press **Override**, type an amount, and later **Restore calculated amount**. The override is clearly marked.
- Changing the store or district clears the override and recalculates.
- Counter sales (`IN_STORE`) never carry a delivery charge and keep the field hidden.

The server never trusts the browser's amount. `resolveOrderDeliveryCharge` recomputes it inside the order transaction from the store's current rules; a submitted override is honoured only when the user holds `orders.edit_price`, is range-checked, and is recorded as `ORDER_DELIVERY_CHARGE_OVERRIDE` with the calculated amount alongside it. An edit that does not move the delivery location and leaves the amount alone keeps the stored historical charge; moving the order to another district re-derives it.

## Ecommerce checkout

A storefront's quote and placement both resolve the same way:

1. Authenticate the site API credential; the site is derived from the credential, never from the request.
2. Read `EcommerceSiteConfig.orderStoreId`.
3. Verify the store still exists, is active and is associated with this site (`EcommerceSiteStore`). Otherwise the request fails with `DELIVERY_CONFIGURATION` and the reason above.
4. Read the store's configuration fresh (never a cached rate card) and run the shared calculator for the requested district.

Quotes expose the amount, its source and any configuration error. When the connected store cannot quote, a cart quote reports `deliveryCharge: null`, `customerCollectable: null`, `deliveryError` and `canPlaceOrder: false` rather than guessing. Order placement recalculates server-side inside the order transaction, ignores any client-supplied amount (the request schema has no such field and rejects unknown keys), associates the order with the connected store and saves the resulting charge as history. Stale quotes are not authoritative: if rates changed between quote and placement, the placement value is the one stored.

Switching a site's order store changes all future quotes and orders; existing orders keep their stored charge.

## Migration

`prisma/migrations/20261221120000_store_delivery_charge_config` is additive first: it creates the store columns/tables, preserves every site's old configuration in `ActivityLog`, then maps the old settings onto the site's `orderStoreId` store:

- `shippingRules.defaultCharge` (else `defaultDeliveryCharge`) → the store default.
- `shippingRules.deliveryChargeTemplates` → groups, in descending priority, so a district shared by two templates stays with the template that used to win.
- A legacy `districtCharges` map → one group per distinct amount (and only when the site had no templates, matching the old behaviour).
- `freeShippingThreshold` has no replacement; its value survives in the audit record.
- Sites with no connected store keep their old values only in the audit record.

Sites that share a store must agree. If two storefronts on the same store carry different configurations the migration raises an exception, lists the affected stores/sites and rolls back entirely — nothing is overwritten silently.

Operator tooling: `node scripts/store-delivery-migration.mjs --check` reports the mapping and any conflict (exit 1), `--align` prints each conflicting site's fingerprint side by side, `--align --apply --canonical-site=<siteId>` deliberately copies one storefront's configuration onto the others before migrating, and `--verify` validates the post-migration state (connected stores active, groups non-empty, amounts in range, district keys normalised, audit record present).

## Tests

- `tests/unit/store-delivery-policy.test.ts` — highest-priority match, default fallback, deterministic tie-breaking, duplicate-district reporting, invalid/inactive/missing configuration, preview.
- `tests/unit/store-delivery-schemas.test.ts` — amounts, canonical districts, uniqueness, priority bounds, strict keys.
- `tests/integration/store-delivery.test.ts` — commands, permissions, audit, duplicate rejection, reorder/delete, recalculation on order creation, override authorisation and audit, counter sales, history preserved across rate changes and edits.
- `tests/integration/ecommerce-delivery.test.ts` — rate card, district quote, store switch, structured configuration errors, cart quote with unknown payable, placement recalculation, client-charge ignoring, store association, history preserved.
- `tests/ui/store-delivery-settings.test.tsx` and the delivery block of `tests/ui/order-form.test.tsx` — the settings editor and the order form's calculation/override behaviour.

For request/response details see [the API reference](ecommerce-api-reference.md); for the wider storefront model see [the site data model](ecommerce-site-data-model.md).
