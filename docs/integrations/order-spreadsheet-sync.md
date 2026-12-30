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
3. **Workbooks** — *Choose workbooks* opens the Google Picker under the
   selected connection’s Google account (multiple workbooks per pick).
   Only workbook/worksheet IDs are stored; BMS never lists Drive files as a
   workaround.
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

## Permissions

| Permission | Scope | Notes |
| --- | --- | --- |
| `orders.spreadsheet.manage` | STORE (elevated) | Required, with its `orders.view` prerequisite, in the target store. **Not** granted to custom roles automatically — assign it per store role deliberately. |
| `integrations.business.use` / `integrations.store.use` | GLOBAL / STORE | Existing connection-use rules. Enforced interactively whenever a permissioned administrator picks workbooks, reads metadata, saves/tests destinations (i.e. when Google access is granted). The background worker runs with **no interactive user** by an explicit system policy: it only drains queue rows for destinations already saved into an enabled store profile, resolves connections server-side by id (never from browser input), and fails per-row when a connection is missing/inactive/unusable. It never creates new access and never pretends an interactive session exists. |

Super administrators hold the permission in every store. UI visibility is
convenience only; the server actions and commands enforce authorization,
store isolation, active-store checks, and connection usability on each call.

## Google platform setup

- **APIs/scopes**: Sheets connections request `openid email profile`,
  `.../auth/spreadsheets`, and the narrow `.../auth/drive.file` (the latter
  only so the Picker can run; BMS never lists or reads Drive files for sync).
  Unrestricted Drive scope is never requested. Connections authorized before
  this feature lack `drive.file`: picking prompts a one-time
  **reauthorize** on the Integrations page; syncing itself keeps working.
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
  never leave the server.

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

Schedule it every 1–5 minutes; overlapping calls are safe (leased claims —
a second worker skips rows another worker holds).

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
