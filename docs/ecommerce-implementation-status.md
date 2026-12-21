# Ecommerce implementation status

**Snapshot:** current working branch, 2026-12-13 (UTC). This is an implementation-status note, not a release approval. The code and checked-in migration are the source of truth.

## Implemented in the working tree

- Site-bound Ecommerce API, OpenAPI 3.1 reference, site admin/configuration, store/catalogue bindings, API keys, admin playground and permission controls.
- Store-owned delivery charges: one default per store plus priority-ordered district groups, one shared calculator for normal orders and storefront quotes, Bangladesh district/upazila validation, idempotent checkout and BMS order/inventory reuse.
- COD and bKash Tokenized Checkout orchestration, encrypted site credentials/tokens, server-side amount verification, state/signature callback checks, pinned same-origin HTTPS return URLs, status capabilities and shared atomic token-call budget.
- Public tracking key rotation, origin-checked browser heartbeat/event routes, consent-aware Meta/Google/TikTok client, server-side event queue/retries, visitor-session analytics and pruning.
- Site-scoped non-test order/payment analytics and an audited, conflict-checked order attribution correction flow.
- Eight Ecommerce architecture, model, API, delivery, payment, tracking, page-flow and status documents in this directory.

## Verification completed without database/provider access

- Prisma schema validation passed using a placeholder local URL; Prisma Client v6.19.3 generation passed.
- `npm run typecheck` passed after the latest application changes.
- `npm run test:unit` passed: **63 test files passed, 436 tests passed, 1 skipped**. This includes source-level migration assertions, Ecommerce API/playground/CORS/schema tests, OpenAPI/playground catalog consistency, site-directory pagination filters, district delivery priority resolution and effective-rate preview, mocked bKash shared-budget/redirect tests, browser consent/URL-sanitization coverage and mapping checks for the expanded tracking event set. The Ecommerce policy guard passed.
- `npm run test:ui` passed: **26 files, 113 tests**, including Ecommerce site-directory search/filter/pagination, deactivate/reactivate confirmation, the store delivery settings editor and the order form's delivery calculation and override. Existing Vite/jsdom/React `act()` warnings were non-failing.
- `npm run lint` passed with **0 errors and 8 warnings**, all pre-existing (`<img>` performance warnings in inventory/rack screens and unused-variable warnings in scripts and fixtures).
- `git diff --check` passed after the latest source/documentation edits.

Store delivery is additionally covered by database-backed integration tests (`tests/integration/store-delivery.test.ts`, 16 cases; `tests/integration/ecommerce-delivery.test.ts`, 9 cases) against a disposable PostgreSQL: the migration maps legacy site rules, aborts on conflicting shared stores, and the quote/placement paths fail closed. The production build (`next build`) renders the settings and order routes.

Outside that delivery scope, the unit-level migration test reads SQL/schema text only and does not prove other migrations apply to PostgreSQL. The bKash unit tests mock the provider and database; they do not prove real network, callback, reconciliation, or settlement behavior. An initial unit run exposed missing test doubles and attempted the default local `127.0.0.1:5432` database, which was unreachable; mocks were corrected and no successful database connection or write occurred. The restricted port `55439` was not accessed.

## Outstanding release checks

1. Review and validate `prisma/migrations/20261213200000_ecommerce_payment_analytics/migration.sql` in an authorized disposable database before deployment. It is manually authored and remains unapplied/unverified in this branch. Do **not** connect to or modify the restricted database on port `55439`.
2. In a merchant-approved bKash sandbox, verify token grant/refresh behavior, create → redirect → callback, signature handling, provider query/execute responses, duplicate callbacks, failure/cancel cases, and exact amount reconciliation. No sandbox or production request has been made here. Keep the shared authorization-call cap in mind (two calls per application key/environment/hour); do not probe credentials casually.
3. Add/execute database-backed tests for payment state transitions, attribution conflicts, and visitor-session retention once a safe test database is explicitly available.
4. Exercise consent grant/revoke and Meta/Google/TikTok loading in a real browser. Current unit tests do not certify vendor SDK behavior or privacy compliance.
5. Run a production build and review deployment environment configuration, especially the 32-byte Ecommerce encryption key, `API_CORS_ORIGINS` and `ECOMMERCE_CRON_SECRET`.

## 15-area acceptance audit

This audit evaluates the requested areas against behavior and verification evidence, not merely the presence of similarly named code. “Implemented” is limited to what was exercised or reviewed; external/database-dependent behavior remains an explicit release gate.

| # | Acceptance area | Current state | Evidence / remaining work |
|---:|---|---|---|
| 1 | Ecommerce navigation and dedicated pages | Implemented | The dashboard exposes Ecommerce plus overview, config, catalogue, stores, payments, keys, tracking, analytics, playground, API docs and attribution routes with server-side permissions. Delivery charges are configured per store under Settings. |
| 2 | Site lifecycle and directory | Partial | Create/edit and reversible deactivate/reactivate are supported. The directory has server-side search, active/inactive filters and pagination; both deactivate/reactivate actions require confirmation. There is no permanent archive/delete workflow; deactivation retains credentials and history. |
| 3 | Independent site configuration and credentials | Implemented for current capabilities | API keys, order-store binding, catalogue mode, COD/bKash, feeds, webhooks and tracking config are site-bound; delivery rates are store-bound. Secret-bearing values are hashed or encrypted and only shown/rotated as designed. |
| 4 | Site attribution, isolation and filtering | Partial | Orders, carts, payment attempts, visitor sessions, tracking events/logs and customer-account associations carry `siteId`; authorized order correction is conflict-checked and audited. Customer acquisition source metadata is absent, and there are no contact/newsletter/review/wishlist/integration-log modules to scope. |
| 5 | Shared catalogue behavior | Implemented | Products/categories remain global BMS records; site-specific publication/exclusion overrides avoid cloning the catalogue. Catalogue reads apply the bound site’s publication rules. |
| 6 | Store availability and order-store policy | Implemented; database runtime pending | Public availability aggregates only `AVAILABLE` across active associated stores; order creation uses the one configured site order store and does not accept a client-selected store. BMS order/inventory services remain authoritative. Database-backed behavior was not run here. |
| 7 | District-based delivery | Implemented | The store owns one default charge plus priority-ordered district groups; one pure calculator serves normal order entry and storefront quotes. A district belongs to exactly one group per store and priorities are unique, so the winning rate is unambiguous. Missing, inactive or unassociated stores fail with a structured configuration error instead of a fallback. Orders snapshot the charge; checkout recalculates it server-side. There is no free-shipping threshold and no include/exclude zone composition. |
| 8 | COD payment flow | Implemented in code; database verification pending | COD uses the existing BMS order collection, pricing, reservation and status rules. Unit/policy checks pass, but no safe database-backed checkout was run in this audit. |
| 9 | bKash Tokenized Checkout | Implemented in code; provider verification pending | Create/execute/query, encrypted credentials/tokens, state/signature callback checks and server-side invoice/amount/status reconciliation are present. Tests mock the provider; no sandbox/live transaction or settlement was run. Refunds are not implemented. |
| 10 | Payment-provider extension architecture | Implemented as an extension point | Payment lifecycle calls use a provider registry/adapter. Only bKash is currently registered; Nagad, Rocket, SSLCommerz and additional operational methods are not implemented. |
| 11 | Client- and server-side tracking | Implemented with verification limits | The consent-gated browser client sends privacy-limited non-Purchase events using a site public key; server-side purchase/provider events use queues, mappings, dedupe and retries. Unit tests cover mapping/consent behavior. Real vendor SDK loading and browser privacy behavior remain unverified. |
| 12 | Analytics and live visitors | Partial | Site-scoped non-test order/payment totals, top products and active/today visitor sessions are shown. API request/error volumes, acquisition source, conversion funnels, unique-view conversion and per-session pageview summaries are unavailable. |
| 13 | OpenAPI contract and reference | Partial | OpenAPI 3.1 documents every public dispatcher operation, shared request schemas and common error/success envelopes; the dashboard reference is generated from it. Route-specific success `data` remains open-shaped, so response payload typing is not complete. Internal cron/admin routes are documented separately, not exposed as storefront operations. |
| 14 | API playground coverage and safety | Implemented for documented operations | Catalog and proxy derive routes/methods/query fields from OpenAPI; path examples are relative, static routes take precedence over parameterized matches, and all catalog operations are represented. Credentials/PII are redacted, test credentials are short-lived, writes require confirmation, and the bKash callback GET also requires UI and server confirmation. This validates the proxy/catalog, not provider success. |
| 15 | Preserve BMS policies, tests and accurate docs | Implemented and verified within non-database scope | The Ecommerce policy guard passes against five pinned core files; 436 unit tests and 113 UI tests pass, and status/API/page-flow/testing docs record partial and unverified areas. No production build, migration application, database-backed checkout or provider runtime is claimed. |

Additional capabilities not currently supplied by this Ecommerce module include storefront content management (banners/static pages/menus), contact/newsletter/review/wishlist features, customer password reset, customer-facing online refund initiation, site-level API usage logs/rate-limit dashboards, and a complete customer acquisition/conversion funnel. These are explicitly out of scope for the current implementation rather than silently represented as complete.

## Deployment cautions

- The baseline migration in this repository is a bootstrap for a new/empty database; do not use it as an upgrade plan for populated installations.
- Never put bKash or tracking provider secrets in browser code. Do not use production credentials for tests.
- A provider completion must be verified server-side; a redirect to the storefront is not evidence of payment.
- Analytics exclude test orders, but the playground's test order still uses configured BMS store/order/inventory policy.
- No commit, push or live-preview/provider verification is asserted by this document.