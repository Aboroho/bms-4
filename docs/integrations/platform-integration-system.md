# Platform integration system

BMS has a reusable framework for connecting external services (Google today;
Dropbox, Slack, Telegram-shaped providers later) without coupling any
consuming feature to a specific vendor. Two kinds of credentials exist and
must never be conflated:

| Kind | Where managed | Who | Stored in |
| --- | --- | --- | --- |
| **Platform credentials** — the deployment's own OAuth client (e.g. Google `clientId`/`clientSecret`) | `/admin/integration-credentials` | **Super Administrator only** (`SessionUser.isSuperAdmin`) | `IntegrationProviderCredential`, AES-256-GCM encrypted |
| **Connected accounts** — a user's Google account authorized via OAuth | `/integrations` | Holders of the `integrations.*` permissions | `IntegrationConnection`, tokens AES-256-GCM encrypted |

Existing integrations are untouched by this layer: courier credentials keep
their own key/format, Meta keeps its account model and OAuth flow, and the
ecommerce/media systems are unchanged.

## Code layout

```
src/features/integrations/          generic framework (feature layering)
  domain/        types, provider/service contracts, scoped errors, scope policy
  infrastructure/credential-crypto.ts   AES-256-GCM envelope (fail-closed)
  infrastructure/provider-registry.ts   provider registrations
  application/   credentials, connections, OAuth, token refresh, authorization,
                 audit, service resolution (the public server API)
  schemas/       zod input schemas for actions
  server/actions.ts                   server actions (all enforcement here)
  server.ts      public barrel for consuming features + page queries
  shared.ts      client-safe type barrel for UI
  ui/components/ integrations-manager, integration-credentials-manager

src/integrations/providers/<provider>/   adapter packages (google/ today)
  http.ts        injected HTTP client + authorizing client (401 refresh+retry)
  auth.ts        OAuth 2 authorization-code protocol
  drive.ts       StorageService adapter
  sheets.ts      SpreadsheetService adapter
  definition.ts  declarative ProviderDefinition
  index.ts       barrel

src/app/api/integrations/<provider>/callback/route.ts   OAuth callback
src/app/(dashboard)/integrations/page.tsx               connected accounts UI
src/app/(dashboard)/admin/integration-credentials/page.tsx  platform credentials UI
```

Consuming features import **only** `@/features/integrations/server`
(`listAvailableConnections`, `getStorageService`, `getSpreadsheetService`,
plus the domain contract types). Provider specifics never leak across that
boundary; errors are normalized `IntegrationProviderError`s.

## Data model

- `IntegrationProviderCredential` — one row per provider id
  (`provider` unique). `encryptedCredentials` holds the JSON bundle
  (e.g. `{clientId, clientSecret, apiKey}`) encrypted as a whole, so adding a
  credential field never needs a migration. `isConfigured` mirrors "all
  required fields are present".
- `IntegrationConnection` — one connected account for **one provider
  service**. `provider` + `serviceId` (`storage` = Google Drive,
  `spreadsheet` = Google Sheets) + `externalAccountId` (the provider's
  stable subject id, e.g. Google `sub`) + scope decide identity: a partial
  unique index on `(provider, serviceId, externalAccountId)` for BUSINESS
  rows and `(provider, serviceId, externalAccountId, storeId)` for STORE
  rows — both `WHERE disconnectedAt IS NULL` — makes duplicate *active*
  connections for the same account+service+scope impossible at the database
  level; the application layer upserts, so reconnecting reactivates the same
  row. The same external account may therefore hold an independent Drive
  connection and an independent Sheets connection (each with its own scope
  and token bundle). Connecting or disconnecting one service never touches
  the other.
- `IntegrationOAuthState` — persistent one-time OAuth state: only the
  SHA-256 hash of the random state token is stored (plus provider,
  `serviceId`, user, intended scope/store/connection, expiry). The callback
  recovers the service from this row — never from client input — so a
  tampered state cannot switch services. Rows are consumed atomically
  (`updateMany` on `consumedAt IS NULL`).

Platform credentials (`IntegrationProviderCredential`) stay **provider-level**:
one Google OAuth client (Client ID/Secret, plus the optional Picker API key)
is shared by the Drive and Sheets connections. Services never get their own
OAuth clients.

Scope invariant (enforced in the schema CHECK constraint *and* in
`domain/scope-policy.ts`):

- `BUSINESS` ⇔ `storeId IS NULL` — available to every store.
- `STORE` ⇔ `storeId IS NOT NULL` — usable only inside that store.

There is deliberately no personal scope. `createdById` is audit metadata
only; it never restricts who may use a connection.

## Permissions

Six keys, following the dependency convention (manage/use depend on view):

| Key | Scope | Risk | Visibility |
| --- | --- | --- | --- |
| `integrations.business.view` | GLOBAL | STANDARD | All BUSINESS connections |
| `integrations.business.manage` | GLOBAL | ELEVATED | Connect/reauthorize/test/disconnect BUSINESS |
| `integrations.business.use` | GLOBAL | STANDARD | Resolve BUSINESS connections as services |
| `integrations.store.view` | STORE | STANDARD | STORE connections in assigned stores |
| `integrations.store.manage` | STORE | ELEVATED | Connect/… STORE in that store |
| `integrations.store.use` | STORE | STANDARD | Resolve STORE connections in that store |

The permission family for any operation is decided by the **connection
record's own scope**, never by client input. A client-supplied `storeId`
is re-checked against the caller's store roles server-side. Super
Administrators bypass via the synthesized session permissions, but
**platform credentials are stricter**: the page, the page query, and every
mutation call `assertSuperAdmin` — a Global Administrator holding every key
is still denied. Navigation visibility (`superAdminOnly` entries) is UX
only and never the enforcement.

## Encryption

`INTEGRATION_CREDENTIALS_ENCRYPTION_KEY` (hex-64 or base64 encoding exactly
32 bytes; generate with `openssl rand -hex 32`). AES-256-GCM with a fresh
12-byte nonce per value, stored as `bms-integrations:v1:<nonce>:<tag>:<ct>`
(base64url). The key is **fail-closed**: missing/invalid keys throw instead
of falling back to plaintext, and plaintext is never logged or returned.
Losing the key makes stored bundles unreadable — the credentials UI shows
an "unreadable" warning and a Super Administrator re-saves; users reconnect
accounts. This key is independent from the courier/ecommerce keys.

Both bundles (platform credentials and per-connection token bundles) are
encrypted with this dedicated envelope; the connection row additionally
keeps non-secret mirrors (`expiresAt`, `grantedScopes`, status) queryable
in plain columns. The token bundle keeps `accessToken`, `refreshToken`,
`expiresAt`, `grantedScopes`, and the display email.

## Google provider

Declarative definition (`src/integrations/providers/google/definition.ts`):
OAuth 2.0 authorization-code flow; credential fields `clientId` (text,
required), `clientSecret` (secret, required), `apiKey` (secret, optional —
for Picker use); services `storage` (Drive) and `spreadsheet` (Sheets).

### Service-specific connections

Drive (`storage`) and Sheets (`spreadsheet`) are **separately connectable**
services under one provider. Each connection authorizes exactly one service
with only that service's scopes, stores its own connection row and token
bundle, and is managed (test / reauthorize / disconnect) independently.
Resolution is exact: `getStorageService()` accepts only `serviceId=storage`
connections and `getSpreadsheetService()` only `serviceId=spreadsheet`;
`listAvailableConnections()` returns active connections for the exact
requested service only. Reauthorization retains the connection's
provider/service/account/scope — a Drive connection can never silently
become a Sheets connection. Platform credentials remain provider-level and
shared (see Data model).

OAuth specifics:

- Per-service least-privilege scopes — identity scopes plus exactly one API
  scope, never both APIs in one authorization:
  - Drive: `openid email profile https://www.googleapis.com/auth/drive.file`
    (only files this app creates/opens — broader files need the Picker +
    `contentView` grant, out of scope for v1; **no unrestricted `drive`**).
  - Sheets: `openid email profile https://www.googleapis.com/auth/spreadsheets`.
- `access_type=offline` + `prompt=consent` so a refresh token is issued and
  reauthorization is explicit; `include_granted_scopes=false`.
- **Redirect URI (exact match matters):** Google rejects the code exchange
  unless the `redirect_uri` sent to the token endpoint is byte-identical to
  the one sent in the authorization URL and to the one registered in Google
  Cloud Console. One resolver (`resolveGoogleOAuthConfig` in
  `src/integrations/providers/google/oauth-config.ts`) computes it for both
  steps and for the admin diagnostics view: prefer `PUBLIC_BASE_URL`, fall
  back to `BETTER_AUTH_URL`, normalize trailing slashes, require `https://`
  in production, and reject credentials/query/fragments/paths. The URI is
  never derived from the request Host header (proxies and internal Dokploy
  hostnames make that unreliable). The callback path is the single constant
  `GOOGLE_OAUTH_CALLBACK_PATH = '/api/integrations/google/callback'`.
- "Test connection" is service-aware: it calls the Drive API for Drive
  connections and the Sheets API for Sheets connections (an identity lookup
  alone proves only authentication, not the service grant).

### Google Cloud setup (end to end)

1. In Google Cloud Console, create/select a project and enable the **Google
   Drive API** and the **Google Sheets API**.
2. Under APIs & Services → Credentials, create an OAuth 2.0 Client ID of
   type **Web application**.
3. In Dokploy, set `PUBLIC_BASE_URL` to this deployment's public origin
   (scheme + host only — e.g. `https://bms.example.com`, no path, no trailing
   slash needed) and restart so the app picks it up.
4. Open **Admin → Integration Credentials** in BMS. The Google card's
   "Google OAuth configuration" section shows the exact redirect URI (and
   which variable supplied it) computed from the live environment. Copy it
   and add it under **Authorized redirect URIs** for the OAuth client — it
   must match exactly, including scheme and path:
   `https://<your-domain>/api/integrations/google/callback`.
5. Save the Client ID/Secret (and optional API key) on the same card — one
   credential set serves both services.
6. Go to **Integrations** and connect Google Drive and Google Sheets
   separately (each asks for its own consent). Verify with "Test" per
   connection.

Troubleshooting `redirect_uri_mismatch`: the origin in `PUBLIC_BASE_URL`
differs from the domain registered in Google Cloud (or vice versa), `http://`
is used in production, or a stale value is still registered. The diagnostics
section names the variable to fix; configuration problems block OAuth with
that message instead of a silent mismatch.
- Begin: the server action stores a hashed one-time state row and sets an
  httpOnly `bms_integration_oauth_state` cookie whose value is the raw
  state; the browser is redirected to Google's consent screen with
  `prompt=select_account consent` semantics (account chooser).
- Callback: the route verifies cookie == query state, loads the state row
  by hash, checks expiry/user/provider, consumes it, re-checks the
  caller's manage permission for the intended scope, recovers `serviceId`
  from the state row (never from the client), exchanges the code
  server-side, fetches the OIDC identity, and upserts the connection by
  `(provider, serviceId, externalAccountId, scope[, storeId])`. On
  reauthorization the state's service is verified against the target
  connection's service. The refresh token from the exchange is preserved
  whenever Google omits a new one. Failures audit a sanitized event (with
  `serviceId`), create no connection, and redirect to `/integrations` with
  a friendly `integrationError` — tokens/codes never reach the browser.

Token lifecycle (`application/token-service.ts`): resolution refreshes when
the stored expiry is within a 60s skew, persists the new bundle first, and
passes a token provider to adapters. `invalid_grant` on refresh marks the
connection `REVOKED` (terminal until reconnect). Adapters additionally get
one transparent 401 → refresh → retry from `GoogleApiClient`.

Drive semantics: uploads use multipart `uploadType=multipart`; **delete is
trash** (`trashed: true`), never permanent deletion; moves patch
`addParents`/`removeParents` after reading current parents.

## Service contracts

`domain/service-contracts.ts` defines provider-agnostic async contracts —
`StorageService` (list/get metadata/create folder/upload/download/move/
rename/trash) and `SpreadsheetService` (create/list worksheets/read range/
write range/append/clear/export all sheets). Resolution
(`application/service-resolution.ts`) is exact-service and explicit about
choice: `getStorageService()` accepts only connections whose `serviceId` is
`storage` and `getSpreadsheetService()` only `spreadsheet` (a cross-service
`connectionId` is rejected); callers pass a `connectionId` (validated for
provider support, exact service, ACTIVE status, scope usability in the
target store, and `use` permission) or list
`listAvailableConnections(user, {service, storeId})` — which returns only
active connections for the exact requested service — and pick. Nothing
auto-picks an arbitrary connection.

## Adding a provider

1. Add `src/integrations/providers/<id>/` with a `ProviderDefinition`
   (credential fields + services), an injected-HTTP client, and adapters
   implementing the domain contracts. Declare each service with a stable
   `id`, name, description, `logoPath`, and (for OAuth providers) its own
   `oauthScopes` — services are connected independently and each
   authorization requests only that service's scopes. Ship the brand
   artwork as local static SVGs under
   `public/integrations/{providers,services}/` and reference them by path;
   logo paths come only from these source-controlled definitions. No Prisma
   change: credential bundles are opaque encrypted JSON and `serviceId` is
   already stored on connections/states.
2. Register it in `infrastructure/provider-registry.ts` (`REGISTRATIONS`)
   with its service factories and, for OAuth, `ProviderOAuthHandlers`
   (service-aware authorize URL, code exchange, identity, refresh, test)
   plus a callback route under `src/app/api/integrations/<id>/callback/`.
   An optional `oauthConfigurationView` surfaces operator diagnostics (e.g.
   the exact redirect URI) on the credentials page; compute it from the
   same resolver the OAuth flow uses — never reconstruct it in the UI.
3. The UI, permissions, audit, encryption, and resolution layers are
   generic and need no changes. Never load executable provider code from
   the database — the registry stays source-controlled.

## Audit

Lifecycle events are recorded via `recordActivity` with safe metadata only
(provider, `serviceId`, scope, store, status, error codes — never values):
`PROVIDER_CREDENTIALS_SAVED/CLEARED/TESTED`, `CONNECTION_STARTED/CONNECTED/
REAUTHORIZED/TESTED/TEST_FAILED/DISCONNECTED/TOKEN_REFRESH_FAILED`, plus
permission denials. OAuth failures audit without creating a connection.

## Operations

- Required env (see `.env.example`): `INTEGRATION_CREDENTIALS_ENCRYPTION_KEY`,
  and `PUBLIC_BASE_URL` (or `BETTER_AUTH_URL`) for the OAuth redirect URI.
  Compose/Docker forward the key; the Dockerfile build uses a dummy value.
- Migrations: `20261230000000_integrations` adds the three tables, the
  scope CHECK constraint, and the partial unique indexes.
  `20261230010000_integration_service_connections` (forward-only) adds
  `serviceId` to connections and OAuth states and replaces the partial
  unique indexes with service-aware ones. Existing rows/credentials are
  preserved: legacy connections are assigned deterministically to a single
  service from their recorded grant (Sheets-only grants → `spreadsheet`,
  everything else → `storage`) — no second connection is fabricated, so the
  other service still needs its own authorization. The baseline migration
  and existing courier/Meta schema are unchanged.
- Coverage: `tests/unit/integration-*.test.ts` (crypto, registry/scope
  policy, Google adapters with scripted HTTP), `tests/integration/integrations.test.ts`
  (platform credentials, OAuth state machine, scope isolation, refresh/
  revocation, lifecycle), `tests/ui/integrations-manager.test.tsx`,
  `tests/ui/integration-credentials-manager.test.tsx`.
