/**
 * Content for the Ecommerce API **manager** documentation.
 *
 * Audience: the BMS staff member or administrator who runs an Ecommerce site,
 * issues API credentials and configures integrations. This is NOT the API
 * consumer reference — it explains how to operate the API, not how to call it.
 */

export type ManagerDocSection = { id: string; title: string; summary: string };

export const ECOMMERCE_MANAGER_DOC_SECTIONS: ManagerDocSection[] = [
  { id: 'credentials', title: 'What API credentials are', summary: 'Live and test keys, what they grant, and how they are stored.' },
  { id: 'create-revoke', title: 'Creating and revoking credentials', summary: 'Issue a key for an integration, and remove access when it is no longer needed.' },
  { id: 'choose-site', title: 'Choosing the correct site', summary: 'Why every credential belongs to exactly one site, and how to confirm which.' },
  { id: 'scopes', title: 'How scopes control access', summary: 'Which scopes to give which kind of integration.' },
  { id: 'rotation', title: 'Rotation and security practice', summary: 'Keeping credentials safe and replacing them without downtime.' },
  { id: 'tracking-config', title: 'Configuring tracking integrations', summary: 'Meta, Google and TikTok, browser keys and event switches.' },
  { id: 'payment-config', title: 'Configuring payment integrations', summary: 'Store-scoped COD, bKash and SSLCommerz settings.' },
  { id: 'playground', title: 'Using the playground safely', summary: 'What it isolates, what it does not, and how to avoid changing live data.' },
  { id: 'troubleshooting', title: 'Troubleshooting', summary: 'Diagnosing authentication and integration failures.' },
  { id: 'identify', title: 'Identifying a site and its credentials', summary: 'Working out which site and key an integration is actually using.' },
];

export const MANAGER_DOCS = {
  credentials: {
    intro: 'An Ecommerce API credential is a password that lets an external storefront call this BMS installation on behalf of one Ecommerce site. It is what connects a website to your catalogue, stock, orders and payments.',
    points: [
      { title: 'Two kinds exist', body: 'A **live** credential starts with `ec_live_` and is what a real storefront uses. A **test** credential starts with `ec_test_` and is created automatically, for a few minutes at a time, by the staff playground — you never create one by hand.' },
      { title: 'Each credential belongs to exactly one site', body: 'A credential issued for “Main online store” can only ever read and write that site’s data. It cannot see another site’s products, orders or customers, even if someone edits a URL. If you run several storefronts, each one needs its own credential.' },
      { title: 'The secret is shown once', body: 'When you create a credential the full key is displayed a single time. Only a one-way hash is stored afterwards, so it can never be shown again or recovered. If it is lost, revoke it and create a new one.' },
      { title: 'Only metadata stays visible', body: 'The credential list shows the label, the first characters (the prefix), the scopes, when it was last used, and any expiry. The secret itself and its hash are never displayed anywhere in BMS.' },
      { title: 'Credentials are revocable and can expire', body: 'Revoking takes effect immediately — the next request using that key fails. You can also set an expiry date when creating one, which is useful for a contractor or a temporary integration.' },
    ],
  },
  createRevoke: {
    create: [
      'Open the site dashboard, then **Integrations → API credentials**.',
      'Give the credential a label that says where it is used, for example “Production storefront – Vercel” or “Meta catalogue sync”. A clear label is the only way to tell keys apart later.',
      'Choose the scopes. Start from the table in the next section — do not tick everything by habit.',
      'Optionally set an expiry date. Leave it empty for a key that should live as long as the integration.',
      'Press **Create live credential**, then **copy the key immediately** and paste it into the integration’s secret store. Once you close the message it is gone.',
      'Never paste the key into a ticket, an email, a chat message or a screenshot. Anyone holding it can read your catalogue and, with `write`, create orders.',
    ],
    revoke: [
      'In **Integrations → API credentials**, find the credential and press **Revoke**.',
      'Requests using that key stop authenticating immediately, so make sure the integration has been switched to its replacement key first.',
      'Revocation cannot be undone — create a new credential if you need access again.',
      'Revoke straight away if a key was pasted somewhere public, a laptop was lost, a contractor finished, or the **Last used** date shows traffic you do not recognise.',
    ],
  },
  chooseSite: {
    intro: 'The site you select in the site dashboard is the site every credential you create there belongs to. There is no way to point a credential at a different site afterwards — if you picked the wrong site, revoke the key and issue a new one from the correct site.',
    how: [
      'Open the Ecommerce site directory in the main BMS dashboard and check the site name and slug.',
      'Use **Manage site** on the correct site. The site name, its status badge and its slug are shown at the top of every page in the site dashboard, so you can always confirm where you are.',
      'Before creating a credential, confirm the slug shown in the site header matches the storefront you are connecting.',
      'The **Storefront URL** configured under **General** is the address that the site’s customers use. It is also the origin that payment return URLs and browser tracking must match, so an incorrect value there will break bKash, SSLCommerz and browser tracking.',
    ],
    warning: 'Creating a credential on the wrong site is the most common integration mistake. The symptom is a storefront that returns an empty catalogue: the key works, but it belongs to a different site whose catalogue is empty.',
  },
  scopes: {
    intro: 'Scopes decide what a credential is allowed to do. The API refuses any request whose scope is missing, and tells the caller which scope it needed. Grant the narrowest set that works.',
    table: [
      { scope: 'read', allows: 'Read published catalogue, categories, brands, aggregated stock availability, published pages, active banners, delivery charges, enabled payment methods, approved reviews, quotes, and the site’s public configuration.', give: 'Any storefront, a static-site build, or a catalogue feed. This is the safe default and is enough for a read-only shop front.' },
      { scope: 'write', allows: 'Create and change carts, place orders, start bKash and SSLCommerz checkouts, submit reviews, write wishlists, change customer profiles and addresses, and send analytics events.', give: 'The storefront **server** only — the part that actually creates orders and takes payment. Never put a `write` credential in browser code.' },
      { scope: 'customer', allows: 'Register and sign in customers, read and update their profile and addresses, change passwords, handle password resets, and read and cancel their own orders.', give: 'The storefront **server**, if you offer customer accounts. Without it, browsing and guest checkout still work.' },
    ],
    recommendations: [
      { integration: 'Read-only catalogue site or static build', scopes: 'read', why: 'It only ever displays data.' },
      { integration: 'Full storefront with guest checkout only', scopes: 'read, write', why: 'It creates orders but has no customer accounts.' },
      { integration: 'Full storefront with customer accounts', scopes: 'read, write, customer', why: 'It signs shoppers in and shows their order history.' },
      { integration: 'Scheduled catalogue or price feed', scopes: 'read', why: 'It only reads. It cannot place an order even if it is compromised.' },
      { integration: 'Analytics / server-side conversion tracking', scopes: 'write', why: 'Sending tracking events is a write. Use a dedicated key so it can be rotated on its own.' },
    ],
    warning: 'Never put any API credential in browser code, mobile app bundles, or a public repository. A key in the browser is a public key. Browser-side tracking uses a separate, deliberately limited **public tracking key** instead.',
  },
  rotation: {
    intro: 'Rotating a credential means replacing it with a new one. Rotate on a schedule, and immediately after any suspected exposure.',
    steps: [
      'Create a new credential with the same label and scopes. Give the label a version, for example “Production storefront – 2026-01”.',
      'Deploy the new key to the integration and verify it works — the site dashboard’s **Last used** column starts updating on the new credential.',
      'Once traffic has moved, revoke the old credential.',
      'Keep at most one active credential per integration, so a leaked key can always be traced to exactly one place.',
    ],
    practices: [
      'Store keys in the hosting platform’s secret store, not in source control or a `.env` committed to git.',
      'Use a separate credential per integration and per environment, so you can rotate or revoke one without affecting the others.',
      'Set an expiry on credentials issued to outside parties.',
      'Review the credential list periodically. **Never used** on an old credential means it is forgotten and should be revoked.',
      'The feed token and the public tracking key are separate credentials with their own rotate buttons — rotating the API key does not change them.',
      'Set a storefront URL under **General** before enabling payments or browser tracking; both validate against that exact origin.',
    ],
  },
  trackingConfig: {
    intro: 'Tracking sends storefront events such as PageView, ViewContent and Purchase to Meta, Google and TikTok so advertising and conversion reporting work.',
    steps: [
      'Open **Tracking → Configuration** in the site dashboard.',
      'Enable each provider you use and enter its public identifier: the Meta pixel id, the Google measurement id, the TikTok pixel id.',
      'Enter the server-side credential for each provider — the Meta conversions API access token, the Google Measurement Protocol API secret, the TikTok access token. These are encrypted at rest and are never shown again after saving.',
      'Choose which events are enabled, and review the data mapping that decides which fields are sent for each event.',
      'Rotate the **public browser tracking key** and give it to the storefront developer. This is the key that goes into browser code; it is deliberately limited.',
      'Use **Test send** to verify a provider before you go live.',
    ],
    notes: [
      'Provider secrets are never returned to the browser and never appear in the storefront’s configuration response — only the public pixel and measurement ids do.',
      'Purchase events for real orders are enqueued by BMS server-side. Browser and server copies share the same event id, so a purchase is not counted twice.',
      'Browser events using the public key must come from the configured storefront origin and can never claim a purchase. That is what stops anyone posting fake conversions.',
      'The **Event logs** tab shows what was sent, what failed, and lets you retry individual failures.',
      'Consent is your responsibility: the storefront must only initialise tracking after the visitor has agreed to it.',
    ],
  },
  paymentConfig: {
    intro: 'Payments are configured on the **store**, not on the site, because the store is what actually receives the money. A site inherits the payment methods of its order-creation store.',
    steps: [
      'Open **Payments** in the site dashboard. It shows the effective configuration and states exactly where it comes from — usually “Inherited from store …”.',
      'Press the link to the store’s own payment settings. You need the store payment permission to open it.',
      'Enable cash on delivery, and/or bKash, and/or SSLCommerz, and enter the merchant credentials for the gateways you use. Secrets are encrypted at rest and never displayed again.',
      'Choose the environment. Start in **sandbox** and use test credentials; switch to **production** only when you have completed an end-to-end test.',
      'Use the **Test credentials** button to confirm the gateway accepts them before you enable the method.',
      'Return to the site’s **Payments** page and confirm the effective methods now show as enabled.',
    ],
    notes: [
      'Always confirm the displayed **source**. If a site still shows “Legacy site-level configuration”, saving the store configuration takes precedence from then on, and the old data is preserved rather than deleted.',
      'bKash and SSLCommerz require the site’s **Storefront URL** to be a correct HTTPS address — return URLs must match that exact origin, and checkout is refused otherwise.',
      'If no order-creation store is configured for the site, checkout cannot take payment at all. Set it under **Stores & inventory**.',
      'The storefront developer must verify every payment server-side before fulfilling an order. A shopper returning to the “thank you” page is not proof of payment.',
    ],
  },
  playground: {
    intro: 'The API playground lets staff send real API requests from the site dashboard without needing an external client. It is a genuine request against the real API — read the warnings carefully.',
    whatItIs: [
      'Every request goes through the real API, with the real authorization, scope and site checks. It is not a mock.',
      'If you leave the API key blank, a **temporary test credential** is created for that single request and deleted immediately afterwards, even if the request fails.',
      'If you paste a live API key, the request runs with that key’s real permissions and its real effects.',
      'Writes always ask for confirmation before they are sent.',
    ],
    whatItIsNot: [
      'A temporary test credential does **not** give you an isolated database, a separate inventory pool or a sandboxed order pipeline. There is no sandbox mode.',
      'A test order is marked as test data, but it is created in the **real** order-creation store and follows the **real** stock reservation policy. It can therefore reduce real available stock, and it appears in the ordinary order lists unless filtered out.',
      'Customer accounts, addresses, wishlists and reviews created through the playground are real and permanent. Nothing is rolled back when the request finishes.',
      'bKash and SSLCommerz cannot be started with a temporary test credential at all — they are refused. To exercise them you must paste a live key, and that can start a real payment in whatever environment the gateway is configured for.',
      'Events sent to analytics providers are refused for temporary test credentials, so the playground cannot send fake conversions to Meta, Google or TikTok.',
      'The temporary credential expires after five minutes in any case, and is removed as soon as the request completes.',
    ],
    safeUse: [
      'Use read operations freely — they change nothing.',
      'Before any write, use a disposable product, a test customer name and address, and a small quantity.',
      'Prefer testing order creation when the site’s order store is a dedicated test store, or be ready to cancel the order afterwards.',
      'Never paste a production live key to try something out; create a dedicated credential for testing and revoke it afterwards.',
      'Remember that clearing the console only clears your screen — it does not undo anything the request did.',
    ],
  },
  troubleshooting: {
    intro: 'Most integration problems are one of a small number of causes. Work through this list before assuming a bug.',
    items: [
      { symptom: '401 UNAUTHENTICATED on every request', causes: 'The key is wrong, was revoked, has expired, or the site is deactivated.', fix: 'Check the credential list for a “Revoked” badge and an expiry in the past. Check the site status badge in the site header. If all is well, create a fresh key and try again.' },
      { symptom: '403 FORBIDDEN naming a scope', causes: 'The credential does not carry a scope the endpoint needs.', fix: 'Create a new credential with that scope, or use an existing one that has it. Scopes cannot be edited on an existing credential — issue a new one and revoke the old.' },
      { symptom: 'An empty catalogue from a working key', causes: 'The key belongs to a different site than the one you are editing, or no products are published on this site.', fix: 'Confirm the site slug in the site header, then check **Catalogue** to see whether the products are published. See “Identifying a site and its credentials” below.' },
      { symptom: '422 VALIDATION on order creation', causes: 'Insufficient aggregate stock with low-stock orders disabled; guest checkout disabled while no customer is signed in; the payment method disabled; an unrecognised delivery district; or a line that is not published on this site.', fix: 'The message and the field errors name the cause. Check **General** for guest checkout and low-stock orders, **Payments** for COD, **Delivery** for the district, and **Catalogue** for publication.' },
      { symptom: '422 mentioning the storefront URL or return URL', causes: 'The site’s Storefront URL is missing, not HTTPS, or does not match the address the storefront is sending.', fix: 'Set the exact HTTPS storefront address under **General**. Payment return URLs and browser tracking both compare against that precise origin, including the scheme and any subdomain.' },
      { symptom: 'Browser tracking events rejected', causes: 'The Origin does not match the configured storefront URL, the public tracking key is wrong or was rotated, or the browser tried to send a purchase event.', fix: 'Confirm the storefront URL, rotate and redeploy the public tracking key if needed, and make sure purchase events are sent from the storefront server with a full API key instead.' },
      { symptom: 'bKash or SSLCommerz checkout refused', causes: 'The gateway is not enabled or its credentials are incomplete for the order-creation store; the site has no order-creation store; or the storefront URL does not match.', fix: 'Check **Payments** (the effective source and method states) and **Stores & inventory** (the order-creation store), then the storefront URL under **General**.' },
      { symptom: 'Orders are created but stock does not match expectations', causes: 'Stock is aggregated across the site’s associated stores; a store may be missing from the association.', fix: 'Review **Stores & inventory**. Only active associated stores contribute to the availability the API reports.' },
      { symptom: '429 RATE_LIMITED', causes: 'Too many sign-in, registration, reset, review, wishlist, checkout or guest-tracking calls in the current window.', fix: 'Usually the storefront is polling or not debouncing. The limits and their windows are listed in the API user documentation.' },
      { symptom: 'Password reset emails never arrive', causes: 'The email provider is not configured on the server.', fix: 'The **Customers** page shows the email provider status. If it says “console”, messages are written to the server log instead of being sent — configure SMTP on the server.' },
    ],
  },
  identify: {
    intro: 'When something is not working you often need to establish which site and which credential a given integration is actually using.',
    steps: [
      'In **Integrations → API credentials**, the list shows every credential for **this site**, with its prefix, scopes, last-used time and status. If the integration’s key is not in the list, it belongs to a different site.',
      'Compare the key prefix. The first sixteen characters shown in the list match the beginning of the key the storefront is configured with, so you can identify a key without ever seeing the secret.',
      'Check **Last used**. A credential that is being used by your storefront shows a recent timestamp; “Never used” means the integration is using something else or is misconfigured.',
      'To confirm which site a key belongs to, open the playground for that site and send `GET /health`. The response contains `site`, which is the slug of the site the credential resolved to.',
      'Cross-check the storefront URL under **General** against the address the integration runs on. They must match exactly for payments and browser tracking.',
      'If you cannot identify a key at all, treat it as compromised: revoke it, issue a new one and update the integration.',
    ],
  },
};

export const MANAGER_WARNINGS: Array<{ title: string; body: string }> = [
  { title: 'Live credentials are live', body: 'A live key acts on real data the moment it is used: real orders, real stock reservations, real customer records and, with a gateway configured, real payments. Treat every request made with one as a production action.' },
  { title: 'State-changing requests are not reversible', body: 'Creating an order reserves stock. Creating a customer account creates a permanent record. Nothing the API does through the playground or through an integration is automatically rolled back.' },
  { title: 'There is no sandbox database', body: 'Test credentials do not create a separate database or a separate inventory. They are a short-lived, limited-scope key against the same live data.' },
  { title: 'Secrets are shown once', body: 'API keys, feed tokens, public tracking keys and payment gateway secrets are displayed once and stored encrypted or hashed. Put them straight into a secret store.' },
  { title: 'Revocation is immediate and permanent', body: 'Revoking cuts access off at once and cannot be undone. Always move the integration to a new key before revoking the old one.' },
];
