# Ecommerce delivery and shipping system

This feature describes storefront delivery **pricing and address validation**. It does not create a separate courier integration or book a carrier; after order creation, the existing BMS order/courier lifecycle remains authoritative.

## Site configuration

`EcommerceSiteConfig` stores:

- `defaultDeliveryCharge` — fallback fee if no district-specific fee exists.
- `freeShippingThreshold` — site-level threshold fallback.
- `shippingRules` JSON — optional `defaultCharge`, legacy `districtCharges` map, priority-ordered `deliveryChargeTemplates`, and `freeShippingThreshold` override.
- `orderStoreId` — the associated active BMS store used for order creation; clients cannot select a store.
- `allowLowStockOrders` — controls the existing aggregate Available-stock check at checkout.

All storefront currency and order prices are in BDT. The admin delivery form saves through the existing site update action. Its rate preview evaluates all supported districts at a chosen subtotal through the same policy calculator as checkout; it is illustrative and does not save or reserve anything. Changes are audited with before/after values and apply to future quotes/orders; existing orders keep their stored delivery charge.

## Fee resolution and priority templates

For a subtotal and normalized Bangladesh district:

1. If `shippingRules.deliveryChargeTemplates` contains templates, sort them by numeric `priority` descending and use the first template whose `districts` contains the selected district. A larger priority number wins; template priorities and names must be unique, and a district can appear only once within each template.
2. If templates are configured but none matches, use the default directly; do not fall back to the legacy district map.
3. When no templates are configured, preserve the existing behavior and use a matching `districtCharges[district]` rate if present.
4. Otherwise use `shippingRules.defaultCharge`, then `defaultDeliveryCharge`.
5. Resolve the free-shipping threshold from `shippingRules.freeShippingThreshold`, falling back to the site-level `freeShippingThreshold`. If the discounted customer-collectable subtotal is greater than or equal to the threshold, delivery is `0.00` regardless of the matched rate.

A template has this shape: `{ "name": "Dhaka Metro", "priority": 100, "districts": ["Dhaka", "Gazipur"], "deliveryCharge": "60.00" }`. District aliases are canonicalized and validated against supported Bangladesh districts. Amounts must be non-negative. If an upazila is supplied, it must belong to the selected district. No database migration is needed because templates are stored in the existing `shippingRules` JSON configuration.

## API

- `GET /api/ecommerce/v1/shipping/methods` reads public site delivery settings.
- `POST /api/ecommerce/v1/shipping/quote` accepts `{ subtotal, district }` and returns the server-calculated amount/currency.
- `/cart/quote`, `/checkout/quote` and `/checkout/validate` quote current line prices, coupons, inventory availability and delivery.
- Both COD and bKash order creation calculate the final delivery charge on the server. Caller-provided totals are not trusted.

## Order and inventory behavior

The storefront submits published stock-item IDs and quantities. Checkout re-fetches active/published items, prices, coupon policy and aggregate stock, then calls BMS order creation with the configured order store. The inventory/order transaction and reservation semantics are inherited from BMS. A customer cannot use a shipping quote to reserve stock; reservation only occurs in successful order creation.

After order placement, subsequent courier booking, handoff, delivery status and settlement are managed through BMS's existing operations. Ecommerce shipping rules are not courier-service selection, label generation or carrier API settings.

## Admin and audit

The site **Delivery** page (`/ecommerce/[siteId]/delivery`) is permission-gated by `ecommerce.manage`. Saved defaults, legacy district rates, priority templates and threshold values are audited. The preview identifies the winning template/priority or default fallback. Site store and order-store bindings are managed separately; the configured order store must remain associated and active.

For route payloads and current schema constraints, see `src/features/ecommerce/schemas.ts`, `src/features/ecommerce/service.ts` and the [API reference](ecommerce-api-reference.md).