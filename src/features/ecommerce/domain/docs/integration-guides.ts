/**
 * Step-by-step integration guides for the Ecommerce API user documentation.
 *
 * Every example uses realistic values. Placeholders that the developer must
 * replace are always written as `REPLACE_WITH_…` or wrapped in `<…>` and are
 * called out in the surrounding text — nothing here is a real credential.
 */

export type IntegrationGuide = {
  id: string;
  title: string;
  summary: string;
  steps: Array<{ title: string; body: string; code?: string; language?: 'bash' | 'json' | 'javascript' }>;
  notes?: string[];
};

const HOST = 'https://your-bms-host.example';
const BASE = `${HOST}/api/ecommerce/v1`;
const KEY = 'ec_live_REPLACE_WITH_YOUR_API_KEY';
const C = (path: string, extra = '') => `curl -s \\\n  -H 'Authorization: Bearer ${KEY}'${extra} \\\n  '${BASE}${path}'`;

export const INTEGRATION_GUIDES: IntegrationGuide[] = [
  {
    id: 'catalogue',
    title: 'Loading a product catalogue',
    summary: 'Fetch categories, brands and a paginated product list for listing pages.',
    steps: [
      {
        title: 'List the categories to build your navigation',
        body: 'Only categories that actually have products published on this site come back, so your menu never contains empty pages.',
        code: C('/catalog/categories'),
        language: 'bash',
      },
      {
        title: 'Fetch a page of products',
        body: 'Use `category` to filter to one category, `sort=newest` for a new-arrivals page, and `pageSize` up to 100. The `ETag` in the response lets you revalidate cheaply on the next request.',
        code: C('/catalog/products?category=bags&page=1&pageSize=24&sort=newest'),
        language: 'bash',
      },
      {
        title: 'Show the right price and stock state',
        body: 'Each product carries `priceFrom` for a listing card, and each variant carries `price` (what the shopper actually pays), `listPrice`, `discountPrice`, `onSale`, `available` and `inStock`. `available` is the aggregate across all warehouses and shops serving this site — it is the number you should show, and it is the same number checkout validates against.',
      },
    ],
    notes: [
      'Store `ETag` with the response and send it back as `If-None-Match`; you will get `304 Not Modified` when nothing changed.',
      'Do not cache responses to requests that used `q=` — searches are deliberately never cached by the API and may contain personal data.',
    ],
  },
  {
    id: 'product-detail',
    title: 'Displaying product details',
    summary: 'Load one product, its variants, its availability and its approved reviews.',
    steps: [
      {
        title: 'Fetch the product by slug or id',
        body: 'Use whichever your routing already has. A product that is not published on this site answers 404, so an unpublished product is never accidentally displayed.',
        code: C('/catalog/products/leather-tote'),
        language: 'bash',
      },
      {
        title: 'Render the description safely',
        body: 'Prefer `descriptionHtml`, which is sanitized server-side against an allowlist. Fall back to `description` as plain text when `descriptionHtml` is null. Never concatenate your own user input into that HTML.',
      },
      {
        title: 'Build the variant selector',
        body: '`variants[]` gives you the purchasable options: each has an `id` (this is the `stockItemId` you put in a cart), `sku`, a human `variant` label, `attributes[]` for swatches, its own `imageUrl`, its own `price`/`discountPrice`/`onSale`, and live `available`/`inStock`.',
      },
      {
        title: 'Load related products and reviews',
        body: 'Both are separate calls so the product page can render before they arrive.',
        code: `${C('/catalog/products/leather-tote/related?limit=8')}\n${C('/catalog/products/leather-tote/reviews?page=1&pageSize=5')}`,
        language: 'bash',
      },
    ],
  },
  {
    id: 'cart',
    title: 'Building a cart',
    summary: 'Create a cart, add lines, apply a coupon and re-validate before checkout.',
    steps: [
      {
        title: 'Create the cart and keep the token',
        body: '`cartToken` is returned exactly once. Store it alongside the cart id — without it you cannot read or change this cart again.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  '${BASE}/carts'`,
        language: 'bash',
      },
      {
        title: 'Replace the cart lines',
        body: 'Send the whole `items` array every time; this is a replace, not an append. Use the variant `id` from the catalogue as `stockItemId`.',
        code: `curl -s -X PATCH \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Cart-Token: REPLACE_WITH_RETURNED_CART_TOKEN' \\
  -H 'Content-Type: application/json' \\
  --data '{"items":[{"stockItemId":"si_1","quantity":2},{"stockItemId":"si_9","quantity":1}]}' \\
  '${BASE}/carts/cart_example_id'`,
        language: 'bash',
      },
      {
        title: 'Apply a coupon',
        body: 'Applying a coupon that does not suit the cart returns 422 with an explanation, so you can tell the shopper exactly why.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Cart-Token: REPLACE_WITH_RETURNED_CART_TOKEN' \\
  -H 'Content-Type: application/json' \\
  --data '{"code":"EID10"}' \\
  '${BASE}/carts/cart_example_id/coupon'`,
        language: 'bash',
      },
      {
        title: 'Re-validate just before checkout',
        body: 'Prices and stock can change while a shopper browses. `POST /carts/{cartId}/validate` recalculates everything against live data and tells you per line whether the quantity is still sufficient.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Cart-Token: REPLACE_WITH_RETURNED_CART_TOKEN' \\
  '${BASE}/carts/cart_example_id/validate'`,
        language: 'bash',
      },
    ],
  },
  {
    id: 'checkout-totals',
    title: 'Calculating checkout totals',
    summary: 'Show line prices, coupon discount and the exact delivery charge before the shopper commits.',
    steps: [
      {
        title: 'Ask for a full quote',
        body: 'Send the lines, the coupon and the delivery district. Nothing is created — this is a pure calculation, and it is the same calculation the order creation will perform.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  --data '{"items":[{"stockItemId":"si_1","quantity":2}],"couponCode":"EID10","deliveryDistrict":"Bogura"}' \\
  '${BASE}/cart/quote'`,
        language: 'bash',
      },
      {
        title: 'Show the delivery charge separately',
        body: 'Delivery is owned by the store that fulfils your site. Use `POST /shipping/quote` to preview it on an address form as soon as the shopper picks a district.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  --data '{"subtotal":"2900.00","district":"Bogura"}' \\
  '${BASE}/shipping/quote'`,
        language: 'bash',
      },
      {
        title: 'Offer only the payment methods that are actually enabled',
        body: 'A gateway that is disabled or incompletely configured is simply absent from this list, so you never offer a payment method that will fail.',
        code: C('/payments/methods'),
        language: 'bash',
      },
    ],
    notes: ['The delivery charge you display is a preview. The order is created with the charge recalculated at that moment, and that value is then fixed on the order permanently.'],
  },
  {
    id: 'create-order',
    title: 'Creating an order',
    summary: 'Place a cash-on-delivery order safely, with idempotency.',
    steps: [
      {
        title: 'Generate an idempotency key',
        body: 'Any unique string of 8–120 characters. Keep it for the whole attempt: if the request times out, retry with the same key and the same body and you will get the same order back instead of a duplicate.',
        code: `const idempotencyKey = 'web-' + crypto.randomUUID();`,
        language: 'javascript',
      },
      {
        title: 'Send the order',
        body: 'Note that you never send prices or a store. The server recalculates every amount and creates the order in the store configured for your site. The district must be one of the names from `GET /locations`.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  -H 'Idempotency-Key: web-cart-2026-00001' \\
  --data '{
    "items": [{ "stockItemId": "si_1", "quantity": 2 }],
    "customerName": "Rahim Uddin",
    "customerPhone": "01712345678",
    "deliveryAddress": "House 12, Road 3, Satmatha",
    "deliveryDistrict": "Bogura",
    "deliveryUpazila": "Bogura Sadar",
    "paymentMethod": "COD",
    "externalOrderId": "WEB-10021"
  }' \\
  '${BASE}/orders'`,
        language: 'bash',
      },
      {
        title: 'Handle the response and the possible refusals',
        body: 'You receive the created order including its `code` (show it to the shopper), `customerCollectable` (the amount to collect) and `purchaseEventId` (reuse it in your browser analytics so the purchase is counted once). A 422 means stock was insufficient, guest checkout is disabled, or COD is disabled — the message says which. A 409 means you reused an idempotency key with a different body.',
      },
    ],
    notes: ['If your shopper is signed in, also send `X-Ecommerce-Customer-Token`; the order is then attached to their account and appears in their order history.'],
  },
  {
    id: 'registration-login',
    title: 'Customer registration and login',
    summary: 'Create accounts, sign shoppers in, and keep sessions fresh.',
    steps: [
      {
        title: 'Register',
        body: 'Email and phone must each be unique on this site. The response contains the customer and a `customerToken` — treat the token like a password and keep it in an HTTP-only cookie or your server session, never in local storage.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  --data '{"name":"Rahim Uddin","email":"rahim@example.com","phone":"01712345678","password":"ChangeThisPassword123"}' \\
  '${BASE}/customers/register'`,
        language: 'bash',
      },
      {
        title: 'Sign in',
        body: '`login` accepts either the email address or the mobile number. A wrong password and an unknown account answer identically, so your UI should show one generic message.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  --data '{"login":"01712345678","password":"ChangeThisPassword123"}' \\
  '${BASE}/customers/login'`,
        language: 'bash',
      },
      {
        title: 'Use the session on subsequent calls',
        body: 'Send the customer token in `X-Ecommerce-Customer-Token` together with your API key. If you receive 401 on a customer call, the session has expired or been revoked — sign in again.',
        code: `curl -s \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  '${BASE}/customers/me'`,
        language: 'bash',
      },
      {
        title: 'Merge the guest cart and wishlist after sign-in',
        body: 'A shopper who filled a cart or saved items before signing in should not lose them. Merge both right after a successful login.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  -H 'X-Ecommerce-Cart-Token: REPLACE_WITH_RETURNED_CART_TOKEN' \\
  -H 'Content-Type: application/json' \\
  --data '{"sourceCartId":"cart_guest_example","sourceCartToken":"REPLACE_WITH_GUEST_CART_TOKEN"}' \\
  '${BASE}/carts/cart_example_id/merge'`,
        language: 'bash',
      },
    ],
    notes: ['A session token lasts 30 days. Signing out or changing the password revokes it.'],
  },
  {
    id: 'customer-orders',
    title: 'Retrieving customer orders',
    summary: 'Show a signed-in shopper their order history and one order in detail.',
    steps: [
      {
        title: 'List their orders',
        body: 'Only orders belonging to the session’s customer on this site are returned. There is no parameter that could ask for anyone else’s.',
        code: `curl -s \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  '${BASE}/orders?page=1&pageSize=10'`,
        language: 'bash',
      },
      {
        title: 'Open one order',
        body: 'An order id that belongs to another customer answers 404, identically to an order that does not exist.',
        code: `curl -s \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  '${BASE}/orders/order_example_id'`,
        language: 'bash',
      },
      {
        title: 'Let them cancel when it is still possible',
        body: 'Cancellation goes through the same rules staff use, so an order that has already shipped is refused with a clear message rather than silently accepted.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  -H 'Content-Type: application/json' \\
  --data '{"reason":"Ordered the wrong size"}' \\
  '${BASE}/orders/order_example_id/cancel'`,
        language: 'bash',
      },
    ],
  },
  {
    id: 'tracking',
    title: 'Tracking an order',
    summary: 'Guest tracking from the order code and phone, and richer tracking for signed-in customers.',
    steps: [
      {
        title: 'Guest tracking',
        body: 'The simplest possible tracking page: order code plus the phone number used on the order. A wrong code and a wrong phone number give the same 404, so nobody can probe for valid orders.',
        code: C('/orders/track?code=ORD-001042&phone=01712345678'),
        language: 'bash',
      },
      {
        title: 'Customer tracking with a timeline',
        body: 'For a signed-in customer, the same data plus a `timeline[]` of status changes and, once it ships, the courier’s `trackingCode` and `trackingUrl`.',
        code: `curl -s \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  '${BASE}/orders/order_example_id/tracking'`,
        language: 'bash',
      },
    ],
    notes: [
      'Statuses are already translated for customers — `PROCESSING`, `PRE_ORDER`, `CONFIRMED`, `PREPARING_SHIPMENT`, `SHIPPED`, `DELIVERED`, `RETURN_PROCESSING`, `RETURNED`, `EXCHANGE_PROCESSING`, `EXCHANGED`, `CANCELLED` — and each comes with a ready-to-display `statusLabel`.',
      'Poll at a sensible interval (a minute or more). Guest tracking is rate limited to 30 lookups per five minutes per code/phone pair.',
    ],
  },
  {
    id: 'payments',
    title: 'Handling payment initiation and verification',
    summary: 'Take a bKash or SSLCommerz payment and confirm it server-side.',
    steps: [
      {
        title: 'Start the checkout from your server',
        body: 'Exactly like creating an order, plus a `returnUrl` that must be an HTTPS URL on your configured storefront origin. You receive the order and a pending payment with a `redirectUrl` and a one-time `paymentToken`.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  -H 'Idempotency-Key: web-bkash-2026-00001' \\
  --data '{
    "items": [{ "stockItemId": "si_1", "quantity": 2 }],
    "customerName": "Rahim Uddin",
    "customerPhone": "01712345678",
    "deliveryAddress": "House 12, Road 3, Satmatha",
    "deliveryDistrict": "Bogura",
    "returnUrl": "https://shop.example.com/checkout/complete"
  }' \\
  '${BASE}/payments/bkash'`,
        language: 'bash',
      },
      {
        title: 'Store the payment token before redirecting',
        body: 'Keep `payment.id` and `payment.paymentToken` in the shopper’s session. The token is shown once and is what proves you may read this payment’s status.',
      },
      {
        title: 'Send the shopper to the gateway',
        body: 'Redirect to `payment.redirectUrl`. The gateway returns them to your `returnUrl` with `ecommercePaymentId` and `ecommercePaymentStatus` appended as query parameters.',
      },
      {
        title: 'Verify server-side before you fulfil — this is the important step',
        body: 'The redirect parameters are for display only and can be forged. Always confirm with the status endpoint, which re-queries the gateway when the payment is still pending. Only treat the order as paid when this returns `PAID`.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  --data '{"paymentId":"pay_example","paymentToken":"REPLACE_WITH_RETURNED_PAYMENT_TOKEN"}' \\
  '${BASE}/payments/bkash/status'`,
        language: 'bash',
      },
    ],
    notes: [
      'SSLCommerz works the same way with `POST /payments/sslcommerz` and `POST /payments/sslcommerz/status`.',
      'A `REVIEW` status means the gateway’s answer could not be reconciled. Do not fulfil; show the shopper that the payment is being checked and ask them to contact support.',
      'Payments are only available when your administrator has enabled and fully configured the gateway for the store serving your site.',
    ],
  },
  {
    id: 'reviews',
    title: 'Submitting a review',
    summary: 'Let shoppers leave a review, and display only approved ones.',
    steps: [
      {
        title: 'Submit',
        body: 'Guests can review with a display name; signed-in customers are identified by their session and limited to one review per product. `verifiedPurchase` is decided by the server from the customer’s delivered orders — you cannot set it.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  -H 'Content-Type: application/json' \\
  --data '{"rating":5,"title":"Great quality","body":"Sturdy and well made, delivered quickly."}' \\
  '${BASE}/catalog/products/leather-tote/reviews'`,
        language: 'bash',
      },
      {
        title: 'Tell the shopper it is awaiting moderation',
        body: 'The response has `status: "PENDING"`. Reviews only become public after a staff member approves them, so show the thank-you message from the response rather than the review itself.',
      },
      {
        title: 'Display approved reviews',
        body: 'This returns only approved reviews plus the average rating and the 1–5 breakdown, ready to render as stars.',
        code: C('/catalog/products/leather-tote/reviews?page=1&pageSize=10'),
        language: 'bash',
      },
    ],
  },
  {
    id: 'wishlist',
    title: 'Using wishlist functionality',
    summary: 'Save products for guests and for signed-in customers, then merge on sign-in.',
    steps: [
      {
        title: 'Add an item as a guest',
        body: 'The first call returns a `guestToken`. Store it and send it back as `X-Ecommerce-Wishlist-Token` on every later wishlist call.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  --data '{"productId":"prod_example"}' \\
  '${BASE}/wishlist/items'`,
        language: 'bash',
      },
      {
        title: 'Read the wishlist',
        body: 'With a customer session you do not need a token at all — the wishlist is resolved from the session. With a guest token, send the header.',
        code: `${C('/wishlist', " \\\\\\n  -H 'X-Ecommerce-Wishlist-Token: REPLACE_WITH_RETURNED_WISHLIST_TOKEN'")}`,
        language: 'bash',
      },
      {
        title: 'Remove an item',
        body: 'Idempotent: removing something that is not saved still succeeds.',
        code: `curl -s -X DELETE \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Wishlist-Token: REPLACE_WITH_RETURNED_WISHLIST_TOKEN' \\
  '${BASE}/wishlist/items/prod_example'`,
        language: 'bash',
      },
      {
        title: 'Merge into the account after sign-in',
        body: 'Call this immediately after a successful login. Products are unioned with no duplicates, anything unpublished is dropped, and the guest token stops working.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'X-Ecommerce-Customer-Token: REPLACE_WITH_RETURNED_CUSTOMER_TOKEN' \\
  -H 'Content-Type: application/json' \\
  --data '{"guestToken":"REPLACE_WITH_RETURNED_WISHLIST_TOKEN"}' \\
  '${BASE}/wishlist/merge'`,
        language: 'bash',
      },
    ],
  },
  {
    id: 'tracking-events',
    title: 'Integrating tracking events',
    summary: 'Send browser events from the storefront and purchase events from your server.',
    steps: [
      {
        title: 'Read the public tracking configuration at page load',
        body: 'This gives you the pixel and measurement ids plus which events are enabled, without exposing any provider secret.',
        code: C('/tracking/config'),
        language: 'bash',
      },
      {
        title: 'Send browser events with the publishable key',
        body: 'The browser key is safe to ship in your front-end bundle. Requests must come from the configured storefront origin. Browser events may never claim a purchase or carry customer identifiers — send those from your server.',
        code: `await fetch('${BASE}/tracking/events', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Ecommerce-Public-Tracking-Key': 'ec_track_REPLACE_WITH_PUBLIC_TRACKING_KEY',
  },
  body: JSON.stringify({
    platform: 'meta',
    event_name: 'ViewContent',
    event_id: 'evt_' + crypto.randomUUID(),
    page_url: 'https://shop.example.com/products/leather-tote',
    value: '1450.00',
    currency: 'BDT',
  }),
});`,
        language: 'javascript',
      },
      {
        title: 'Send the purchase event from your server with the full API key',
        body: 'Reuse the `purchaseEventId` returned when the order was created, and use the same `event_id` in your browser pixel. That shared id is what stops the purchase being counted twice.',
        code: `curl -s -X POST \\
  -H 'Authorization: Bearer ${KEY}' \\
  -H 'Content-Type: application/json' \\
  --data '{
    "platform": "meta",
    "event_name": "Purchase",
    "event_id": "pur_10021",
    "value": "2670.00",
    "currency": "BDT",
    "customer": { "email": "rahim@example.com", "phone": "01712345678" },
    "order": { "id": "ord_1", "code": "ORD-001042", "value": "2670.00", "currency": "BDT",
               "items": [{ "sku": "TOTE-BLK", "quantity": 2, "price": "1450.00" }] }
  }' \\
  '${BASE}/tracking/events'`,
        language: 'bash',
      },
      {
        title: 'Send live-visitor heartbeats if you show a live counter',
        body: 'Use random identifiers generated in the browser, never a user id. Only hashes are stored and sessions expire after five minutes.',
        code: `await fetch('${BASE}/tracking/heartbeat', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Ecommerce-Public-Tracking-Key': 'ec_track_REPLACE_WITH_PUBLIC_TRACKING_KEY',
  },
  body: JSON.stringify({
    visitorId: visitorIdFromYourCookie,   // 16–128 chars, [A-Za-z0-9_-]
    sessionId: sessionIdFromSessionStorage,
  }),
});`,
        language: 'javascript',
      },
    ],
    notes: [
      'Responses are always 202. `queued`, `deduplicated` and `skipped` tell you what happened — a `skipped` event means that event type is switched off for this site.',
      'Email and phone values are normalized and hashed before they are forwarded to the analytics provider.',
    ],
  },
];
