# Security and performance review

## Authentication and authorization

- Better Auth sessions back both the web UI and internal `/api/v1`. Routes accept cookie sessions or bearer session tokens; an external integration should use a dedicated, least-privilege staff account, not an administrator's credentials.
- Auth service loads the active application user, role grants, and store assignments. Permission and store scope are distinct; a non-admin cannot gain another store by submitting a different `storeId`.
- Server pages, guarded Server Actions, API routes, and feature services repeat authorization at the server boundary. Administrator bypass and the administrator-only grant set are explicit in the permission catalogue.
- API response errors are normalized and unexpected exceptions return a generic message rather than leaking exception text. Protected query/action responses use `Cache-Control: no-store`.
- Session/password maintenance behavior is documented in [internal API](api/internal-api.md); password changes/admin resets revoke active sessions. Keep session/bearer tokens out of committed files and public browser storage.

## Secret and personal-data handling

- Courier API/webhook and declared secret fields are AES-256-GCM encrypted using a separate `COURIER_CREDENTIALS_ENCRYPTION_KEY`; settings views return masks.
- Ecommerce API credential plaintext is shown at creation only and stored as a hash for authentication. Customer session and cart tokens are hashed. Ecommerce provider tracking/webhook secrets use a separate encryption key.
- Courier/Ecommerce credentials are server-only. E-commerce tracking payloads hash configured personal identifiers before provider delivery; settings and data mapping should be reviewed against the business's privacy requirements.
- The optional Redis order-detail cache excludes courier/raw provider request/response payloads, secrets, password hashes, full customer master addresses/email/notes, and inventory balance authority. Phone/consignment cache lookup keys are HMAC-derived; cache generation/validity remains PostgreSQL-controlled.
- Activity/audit read models redact cost-specific data when the caller lacks `costs.view`.

## Network boundaries

- Courier callbacks verify provider signatures against exact raw request bytes, reject oversized bodies (256 KiB), retain deduplicated redacted event data, and do not use webhook payloads as direct internal line-status commands.
- Ecommerce webhook targets are constrained to HTTPS/public addresses. DNS results are checked (mixed/private results rejected), selected IP is pinned for the actual TLS request to reduce rebinding, redirects are not followed, DNS/request timeouts are bounded, and response body is limited to 64 KiB.
- Internal API CORS uses exact configured origins and does not enable cross-origin cookies/credentials. CORS is not authentication. Use only expected trusted origins.
- Media-library upload requires the global `media.write` permission; the legacy `/api/uploads` adapter also accepts the historical product/printing/settings permissions for older clients. Uploads are signature-sniffed (magic bytes, not declared MIME alone) and capped by the configured maximum file size, with a declared-length pre-check before multipart parsing. Session-gated GETs resolve through the media library by key/alias; `resolveUpload` uses path-relative containment, rejecting traversal and similarly prefixed sibling paths. Chat attachments require `communications.send` (upload) or `communications.history.view` (download) in the conversation account's own store, resolved server-side from the conversation row.
- Media URL import (`importAssetFromUrl`) is SSRF-hardened: every DNS answer must be a public address (private/loopback/link-local/reserved IPv4 and IPv6, including IPv4-mapped forms, are rejected; mixed public+private answers are refused), the connection is pinned to the validated address preserving TLS servername/certificate checks (no second, unpinned DNS lookup — rebinding-proof), redirects are followed manually (max 3) with full re-validation, connect/total timeouts apply, and the response is size-capped **while streaming** (Content-Length is never trusted). The shared classifier in `src/lib/public-ip.ts` also backs the ecommerce webhook-target checks.
- The Meta messaging webhook enforces its 1 MiB body cap **while streaming** (the reader is cancelled past the cap, so chunked or length-lying bodies are never buffered whole), then verifies the HMAC signature over the exact raw bytes before any parsing or persistence.
- Every response carries strict security headers from `next.config.ts` (Content-Security-Policy, `X-Content-Type-Options: nosniff`, frame denial, restricted `Permissions-Policy`); production adds HSTS. Better Auth's preview-host `trustedOrigins` patterns are development-only and never active in production.

## Integrity and concurrency controls

- PostgreSQL transaction callbacks are bounded and retry only recognized deadlock/serialization failures. External HTTP is not performed inside retryable business transactions.
- Inventory rows are locked in deterministic order; negative real-bucket sources are rejected. Document-line movement FKs restrict destructive cascades; a CHECK constraint enforces the typed-reference shape.
- Order/purchase/adjustment/transfer versions, row locks, idempotency keys, unique constraints, and duplicate webhook IDs guard against races and repeated submissions.
- Cancelling an order is separate from permanent deletion; service rejects deletion when money, consignment, return/exchange history, or any inventory movement exists. This explicitly preserves stock provenance.

## Performance and resilience

- Reads are server-scoped and paginated for large order/inventory/movement datasets. Reports/export work is bounded or queued. Prisma connection pool defaults to 10; query profiling is opt-in.
- Redis is optional (`CACHE_ENABLED=false` by default). On outage the app falls back to PostgreSQL. Catalogue freshness uses generation/TTL rules; order-detail cache uses a DB outbox, leases, fencing and idempotent scripts.
- The Redis cache is not used for authorization, stock, payment, or order mutations. Query results required for such decisions remain in PostgreSQL.
- ESLint has 0 errors but 7 warnings: two unused variables in a responsive audit script and five `<img>` warnings in rack screens. Consider Next Image optimization after sizing/remote-loader requirements are understood.

## Limits of this review

This is a source/test review, not a penetration test, dependency/SBOM audit, live traffic load test, backup-restore exercise, secrets rotation drill, external webhook penetration test, or formal privacy/legal assessment. The live courier has not been validated against an account. CI runs the full verification ladder on every push/pull request: lockfile install, Prisma generate + validate, the fresh-database baseline gate, typecheck, lint, unit/UI suites, architecture and ecommerce-policy checks, integration tests against an isolated PostgreSQL, browser E2E, query budgets, a production-dependency audit (high/critical fails), and the production build. Runtime Docker validation against a live deployment remains an operator exercise; so do production database role privileges, TLS termination, reverse-proxy body limits (defence in depth behind the app-level caps), backup encryption/restore drills, alerting, retention, and secret custody/rotation.
