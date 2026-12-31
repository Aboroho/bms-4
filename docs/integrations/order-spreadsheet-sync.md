# Order spreadsheet sync (Orders → Google Sheets)

Authorized store users can mirror orders into Google Sheets worksheets they
choose, with the column layout entirely under their control. Each configured
worksheet receives **one row per order**; BMS writes only the columns the
store mapped, and only those cells. Nothing about order creation, pricing,
statuses, inventory, accounting, or courier flows changes — synchronization
is a read-only consumer of order data.

Entry point: **Orders page → “Spreadsheet” button** (header). The button
appears only for users who hold the spreadsheet-management permission in the
active store (or any store, in All-Stores mode); every action re-authorizes
server-side regardless of button visibility.

## How it works

```
order mutation ──(PostgreSQL trigger, same transaction)──▶ OrderSpreadsheetSyncOutbox (durable queue)
                                                                      │
cron POST /api/orders/cron/spreadsheet-sync ──────────────────────────▶ worker drains the queue:
  latest order snapshot → find order-code row in each destination sheet
  → update mapped cells in place, or append one row → per-destination state + logs
```

- **Enqueue**: database triggers (migration
  `20261231000000_order_spreadsheet_sync`) bump a coalescing generation on the
  outbox row for every exposed-field change — orders, lines, consignments,
  charges, collections, refunds, returns/exchanges, labels. Enqueue happens
  only while the store has an enabled profile with at least one enabled
  destination, inside the same transaction as the change (never inside a
  Google call).
- **Worker**: a leased, idempotent drain (`processOrderSpreadsheetOutbox`).
  Per order it loads the latest snapshot (financials come from the single
  authoritative calculation in the financials domain), groups destinations
  by workbook + connection, and issues batched Google calls
  (`values:batchGet`, `values:batchUpdate`, and for new rows
  `values:append` — the only append endpoint Sheets API v4 supports —
  anchored at the destination's configured first data row). Already synced
  destinations for the same generation + configuration are skipped, so
  retries never duplicate successful rows. Queue rows are scoped: normal
  order changes use the all-destinations scope, while explicit historical
  syncs and manual retries carry a destination id and only ever touch that
  one destination until their Google write succeeds. Each scope has its own
  generation counter per destination, so a scoped generation can never
  suppress an ordinary update (or vice versa).
- **Concurrency**: all-destinations and destination-scoped rows for the same
  order can target the same destination, so the worker serializes per
  (order, destination) with a PostgreSQL session advisory lock before
  reading or writing that spreadsheet. The lock is held on a dedicated
  connection for the whole locate+write sequence (a crashed worker's locks
  die with its connection); contention defers the lease instead of blocking.
  Different orders and different destinations still process in parallel.
  Writes are applied **one destination per Google call** and each outcome is
  recorded immediately, so a partial failure (A written, B failed) keeps A's
  recorded success and only B is retried. Lease completion/parking/release
  are generation-aware: a stale worker can only affect the exact generation
  it claimed, and state is stamped only from snapshots at least as fresh as
  the last recorded one — stale workers cannot park, complete, or overwrite
  newer work.
- **Matching**: each destination designates one matching column containing
  exactly `{{order.code}}`. The worker finds the row by the visible order
  code (stored row numbers are only hints, re-verified every run), with
  ownership-safe rules: a row is updated only when BMS has a record of
  having synced this order with that code; an existing row with the order's
  code but no such record is **never adopted or overwritten** (conflict);
  after an order-code change, the new code must not exist anywhere in the
  sheet (else **collision conflict**) and the previously synced row must be
  present and unambiguous (else conflict) — a previously synced row that
  disappeared parks for a human instead of appending over unknown sheet
  contents. Duplicate codes conflict with nothing written. All writes use
  RAW semantics: only mapped cells are sent (unmapped columns and
  formatting are untouched), `=...` strings stay literal text, and
  numbers/booleans keep their native types.
- **Failures**: classified as retryable (429/5xx/network — exponential
  backoff), needing attention (401/403/revoked — reconnect), permanent
  (404/400 — fix the destination), or conflict (see Matching). Retryable
  failures back off automatically; when every remaining failure for a queue
  row is non-retryable the row is **parked**: it stays pending and visible
  with its reason, but is not claimed again until a manual retry, a
  configuration fix (mapping edit/re-enable revives parked rows for that
  destination), or a fresh change to the order. Parking never blocks other
  destinations of the same order that can still succeed. Every attempt is
  logged without tokens, keys, or cell values.
- Cancellation is a normal update. Deleting orders or removing a destination
  never deletes spreadsheet rows.

## Configuration

Orders → Spreadsheet → *Add destination*:

1. **Store** — auto-selected in single-store mode; choose explicitly in
   All-Stores mode (only stores you may manage are listed).
2. **Connection** — one of your usable Google Sheets connections. Sheets and
   Drive stay separate services; syncing never uses Drive connections.
3. **Workbooks** — two selection methods feed the SAME workbook list
   (deduplicated by spreadsheet ID, removable at any time, same worksheet
   selection and mapping editor afterwards):
   - **Browse Google Drive** opens the Google Picker under the selected
     connection’s Google account (multiple workbooks per pick). Requires
     the `drive.file` grant, the operator API key, and the numeric project
     number (see *Google platform setup*).
   - **Select spreadsheet** opens a native BMS search panel: name search
     (debounced), cursor pagination (“Load more”, 20 per page), name +
     last-modified date per row, Shared Drives included where the account
     supports them, trashed and non-Sheets files excluded. Listing runs
     **entirely server-side** through the selected connection — the browser
     never calls Google and never sees tokens. Requires the read-only
     `drive.metadata.readonly` grant (connections authorized before it
     show a reauthorization prompt; *Browse Google Drive* keeps working
     meanwhile).
   Only workbook/worksheet IDs are stored. Saved destinations are
   re-validated server-side on every save (the workbook must be reachable
   through the SELECTED connection and must be a Google Sheets file —
   arbitrary IDs from another account are rejected by the Sheets API).
4. **Worksheet + rows** — header row (0 = none), first data row.
5. **Matching column** — mandatory; its template must be exactly
   `{{order.code}}`.
6. **Mappings** — drag fields onto columns (desktop) or tap a field then tap
   a column box (mobile/keyboard). Templates support constants, repeated
   fields, and line breaks; a single-token template keeps its native type
   (money stays numeric), mixed templates render text. Writes use RAW
   semantics, so `=SUM(...)` text lands as inert text. Only the 48 registry
   fields exist — internal notes are labelled “(internal)”, database IDs are
   never exposed, and unknown tokens fail validation.
7. **Preview** — the draft renders against a real sample order from the
   store (switchable) showing column, existing header, template, rendered
   value, and empty/matching markers. Preview never writes.

Per destination you can then edit the mapping, run a read-only **Test**,
pause/resume, **Retry failed**, remove the configuration (spreadsheet rows
stay), or queue that destination’s existing orders. **Sync existing orders**
(backfill) accepts an optional order-date range, shows a count first, and is
bounded (5,000 orders per run); re-running is safe because rows match by
order code.

## Multiple line items: one row per order

Each worksheet keeps **exactly one row per order**, identified by the unique
`{{order.code}}` matching column — never one row per line item. An order with
several line items is represented by the `items.*` registry fields, which are
**newline-separated lists, one value per line item, all in the same line
order** (`items.names` line 1 ↔ `items.quantities` line 1 ↔ `items.statuses`
line 1 …). A line item without a variant keeps an **empty line** in
`items.variantLabels` so the remaining columns stay aligned. Adding, editing
or removing a line item rewrites the SAME order row in place (the OrderLine
triggers re-enqueue the order), and order-level financial values always come
from the authoritative financial calculation, never from the item lists.

Example — order `ORD-1001` with two line items (Leather Bag, Brown / Large,
qty 2 at 1500.00; Canvas Tote, Black / One Size, qty 1 at 800.00):

```
Order code:      ORD-1001
Customer:        Rahim
Item names:      Leather Bag
                 Canvas Tote

Item variants:   Brown / Large
                 Black / One Size

Item quantities: 2
                 1

Unit prices:     1500.00
                 800.00

Item statuses:   Pending
                 Pending
```

(Each value shown above occupies its own line inside the single spreadsheet
cell; the first value always refers to the first line item.) The mapping
editor's field list explains this per field, and the live preview renders a
real multi-line order so the alignment is visible before saving. A separate
per-line worksheet is deliberately out of scope: it would need its own unique
line key and per-line reconciliation, and would break the one-row-per-order
matching contract.

## Permissions

| Permission | Scope | Notes |
| --- | --- | --- |
| `orders.spreadsheet.manage` | STORE (elevated) | Required, with its `orders.view` prerequisite, in the target store. **Not** granted to custom roles automatically — assign it per store role deliberately. |
| `integrations.business.use` / `integrations.store.use` | GLOBAL / STORE | Existing connection-use rules. Enforced interactively whenever a permissioned administrator picks workbooks, reads metadata, saves/tests destinations (i.e. when Google access is granted). The background worker runs with **no interactive user** by an explicit system policy: it only drains queue rows for destinations already saved into an enabled store profile, resolves connections server-side by id (never from browser input), and fails per-row when a connection is missing/inactive/unusable. It never creates new access and never pretends an interactive session exists. |

Super administrators hold the permission in every store. UI visibility is
convenience only; the server actions and commands enforce authorization,
store isolation, active-store checks, and connection usability on each call.

## Google platform setup

- **APIs**: Google Sheets API, Google Drive API, and the **Picker API**
  must be enabled on the Google Cloud project.
- **Scopes** (Google Sheets service): `openid email profile`,
  `.../auth/spreadsheets` (sync reads/writes), `.../auth/drive.file`
  (non-sensitive — Picker file selection), and
  `.../auth/drive.metadata.readonly` (native listing). **Never** `drive` or
  `drive.readonly`; the separate Google Drive Storage service keeps its own
  `drive.file`-only scope set.
  - **`drive.metadata.readonly` is a RESTRICTED scope** (verified against
    Google’s current scope classifications): apps using it in production
    must pass restricted-scope OAuth app verification **plus an annual
    third-party security assessment** (CASA via the App Defense Alliance),
    which typically takes several weeks, and the app type must qualify
    (productivity apps do). It grants read-only metadata of the account’s
    files — names, dates, structure — never contents. Until that
    verification is complete for your Cloud project, Google may show an
    unverified-app warning for NEW authorizations. BMS treats the scope as
    strictly optional: without it, only the native listing is unavailable
    (clear reauthorization state in the UI), Picker selection and all
    synchronization keep working, and BMS never silently substitutes a
    broader scope.
- **Reauthorization of existing connections**: connections authorized
  before `drive.file` / `drive.metadata.readonly` lack those grants. Both
  selection methods detect the missing grant and show a reauthorization
  prompt; reauthorizing uses the normal Integrations OAuth flow with the
  connection id retained — the connection record, its service, its store
  association, and every destination/mapping are preserved, and the
  existing refresh token is kept when Google does not return a replacement.
  Background synchronization is never affected by a missing Picker/metadata
  scope: it only needs `spreadsheets`.
- **Picker project number**: Google requires `PickerBuilder.setAppId` with
  the **numeric** Google Cloud project number (Cloud Console → Dashboard;
  not the project-ID slug) whenever the token was granted the narrow
  `drive.file` scope. Configure it as the Google provider’s
  `projectNumber` platform credential (Settings → Integrations → Google).
  When missing or non-numeric, workbook picking stops with a clear
  “project number is missing” message instead of a cryptic Picker failure;
  already-saved destinations keep syncing (sync does not need the Picker).
- **Picker developer key**: the Picker also needs the operator’s Google
  browser API key (public by design — it is not a secret). Configure it as
  the Google provider’s `apiKey` platform credential, and restrict it in
  Google Cloud Console to your BMS origin(s) (HTTP referrer restriction) and
  the Picker/Sheets APIs. If no key is configured, workbook picking is
  unavailable and the dialog says so honestly; destinations already saved
  keep syncing.
- **Tokens**: a short-lived access token is fetched per picker session via a
  narrow server action. It is never persisted, logged, stored in browser
  storage, or placed in URLs. Refresh tokens and the OAuth client secret
  never leave the server; the native listing runs fully server-side and
  returns only safe metadata (id, name, modified date).

## Content Security Policy

The CSP is configured once in `next.config.ts` (applied to every route).
Google Picker needs exactly one addition to the baseline policy:

```text
script-src 'self' 'unsafe-inline' https://apis.google.com
```

(`'unsafe-eval'` remains dev-only.) The Picker’s iframe
(`https://docs.google.com`, `https://accounts.google.com`) is covered by the
existing `frame-src 'self' https:`, its API calls by
`connect-src 'self' https:`, and Google-hosted thumbnails by
`img-src 'self' data: blob: https:` — no further Google origins are allowed,
no wildcards, and the rest of the policy is unchanged. `tests/unit/csp-google-picker.test.ts`
asserts this configuration. If you deploy a stricter CSP elsewhere (reverse
proxy), allow the same single origin in `script-src`.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| Picker script blocked by CSP | `https://apis.google.com` missing from `script-src` — see above. |
| “project number is missing” | The `projectNumber` platform credential is unset or non-numeric (Cloud Console → Dashboard). |
| Picker opens but errors immediately | Picker API not enabled on the project, or the API key invalid/restricted to other APIs. |
| “This connection was authorized before…” (picking) | The connection lacks `drive.file` — reauthorize under Integrations. |
| “Reauthorize it under Integrations…” (listing) | The connection lacks `drive.metadata.readonly` — reauthorize, or keep using Browse Google Drive. |
| Listing empty for an account that has sheets | Search only matches names; Shared Drives need the account to have access — the panel shows an explicit note when Google reports incomplete search coverage. |
| “results may be incomplete” | Google could not apply the query to every Shared Drive — narrow the search or browse My Drive directly. |
| Picker uses the wrong Google account | Picker always runs under the SELECTED BMS connection’s account; pick the right connection in the editor first. |
| Picker “hangs” (button spins forever, nothing opens) | Script/module load failed silently — now fixed with finite timeouts and retry; the button toast shows the exact reason (network blocked, CSP, missing `gapi`, missing `google.picker`). Click Browse again to retry. |
| Picker iframe unclickable or BMS dialog closes on first Picker click | The dialog must be non-modal so the Google iframe (appended to `document.body`) can receive clicks and focus — the spreadsheet dialog already opts out of Radix modal mode; do not switch it back. |
| Picker opens but the search field cannot be typed in | A parent MODAL dialog traps focus — same root cause as above; the dialog must stay non-modal. |
| Picker blank / console CSP frame violation | Reverse proxy or CDN overriding the CSP `frame-src https:` — check the EFFECTIVE response header (`curl -sI https://YOUR-BMS-ORIGIN/orders | grep -i content-security-policy`) for an infrastructure layer replacing the app header. |
| Orders never appear in the sheet | Run `npm run diagnose:order-spreadsheet-sync`: missing triggers/migrations, no enabled destination, no scheduler calling the endpoint, parked rows, or authorization failures are each reported with the fix. |

## Worker cron (Dokploy / any scheduler)

The queue is durable in PostgreSQL; an external scheduler only needs to call
the endpoint periodically (e.g. every minute):

| Item | Value |
| --- | --- |
| Endpoint | `POST /api/orders/cron/spreadsheet-sync?limit=25` (limit 1–100, default 25) |
| Auth | `Authorization: Bearer <ORDER_SPREADSHEET_SYNC_CRON_SECRET>` |
| Secret | dedicated env var, ≥ 32 bytes, generated with `openssl rand -hex 32`; never reuse the ecommerce/media cron secrets; runtime env only — never a Docker build arg |
| Disabled state | secret unset/short → endpoint fails closed (503); the Orders UI reports the sync **endpoint** as not configured and orders simply queue. When the endpoint is configured the UI still cannot verify that a scheduler actually calls it — confirm via the pending count / sync history |

Dokploy example (cron job or external scheduler):

```sh
curl -fsS -X POST \
  -H "Authorization: Bearer $ORDER_SPREADSHEET_SYNC_CRON_SECRET" \
  "https://YOUR-BMS-ORIGIN/api/orders/cron/spreadsheet-sync?limit=50"
```

Schedule it **every 1 minute** (recommended; 1–5 minutes is safe); overlapping
calls are safe (leased claims — a second worker skips rows another worker
holds).

The endpoint answers with the counters to verify processing:

```json
{ "success": true, "data": { "claimed": 1, "completed": 1, "failed": 0,
  "conflicts": 0, "parked": 0, "deferred": 0, "backlog": 0 } }
```

`backlog` is the remaining pending (non-parked) queue size; `parked` rows
need manual attention (fix the destination, then “Retry failed”). Setting the
secret only CONFIGURES the endpoint — it does not start anything: confirm the
Dokploy cron job actually exists and that the pending count in the manager
decreases.

## Verifying the deployment (diagnostics)

The manager dialog shows everything it can see: pending and parked queue
counts, a **“Sync queued orders now”** button (a bounded, permission-checked
manual drain of THIS store’s queue using the same lease/lock machinery as the
cron — useful to prove the pipeline without waiting for the scheduler), and
distinct alerts for: cron secret not configured, missing database triggers /
migrations, parked orders, and per-destination failures in the sync history.

For deep verification against the live database, run the read-only
diagnostic:

```sh
DATABASE_URL=... npm run diagnose:order-spreadsheet-sync
```

It checks the trigger functions and triggers, the applied sync migrations,
per-store profile/destination gating, queue state, the last sync attempts,
and the cron secret (value never printed), and prints the exact Dokploy
configuration above.

Quick manual SQL check that the enqueue machinery exists on the target
database (read-only):

```sql
SELECT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'bms_enqueue_order_spreadsheet_sync') AS fn,
       EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c."oid" = t."tgrelid"
               WHERE NOT t.tgisinternal AND c.relname = 'Order'
                 AND t.tgname = 'bms_order_spreadsheet_sync_order') AS order_trigger,
       EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c."oid" = t."tgrelid"
               WHERE NOT t.tgisinternal AND c.relname = 'OrderLine'
                 AND t.tgname = 'bms_order_spreadsheet_sync_order_line') AS line_trigger;
```

All three columns must be `true`. Source migrations being present in the
repository does NOT mean the production database has applied them.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `ORDER_SPREADSHEET_SYNC_CRON_SECRET` | for syncing | ≥32-byte bearer secret for the cron endpoint. Wired in `.env.example` and `compose.yaml` (runtime only). |

No other new env vars are needed: Google OAuth/client credentials, the
Picker API key, and the Picker project number live in the existing
encrypted integrations platform credentials.

## Data model

Migration `20261231000000_order_spreadsheet_sync` adds five tables,
`20261231010000_order_spreadsheet_sync_scoped_queue` hardens them for
destination-scoped queue rows (`scopeKey`), failure parking
(`parkedAt`/`parkReason`), global per-worksheet store ownership, and a
nullable “last successfully synced code”, and
`20261231020000_order_spreadsheet_sync_concurrency` adds the independent
scoped-generation counter and snapshot stamp:
`OrderSpreadsheetProfile` (per-store enablement),
`OrderSpreadsheetDestination` (workbook/worksheet, rows, matching column,
JSON mappings, config version), `OrderSpreadsheetSyncOutbox` (coalescing
queue with leases), `OrderSpreadsheetSyncState` (per destination+order:
last synced code/generation, last error), and `OrderSpreadsheetSyncLog`
(attempt history — codes and outcomes only, never values or payloads).

## Limitations

- One row per order per worksheet; per-line detail is available only as the
  aggregated `items.*` fields (one cell value per line, newline-joined).
- Appends rely on Google’s table detection (`values:append` with
  `INSERT_ROWS`, anchored at the configured first data row): keep each
  destination worksheet a clean table starting at its data row, without
  stray values in mapped columns below the table.
- Very large values (>50,000 chars per cell) are rejected by Google and will
  surface as permanent failures; narrow the offending template.
- History is retained in `OrderSpreadsheetSyncLog`; there is no built-in
  purge job yet (logs are small: one row per destination attempt).
- A workbook worksheet can be owned by **one BMS store only** (enforced by
  a database unique index across all stores; different worksheets in the
  same workbook may belong to different stores). If you delete the owning
  destination configuration, another store may then claim the worksheet —
  its pre-existing rows still follow the ownership-safe matching rules
  above, so stale rows conflict instead of being overwritten.
