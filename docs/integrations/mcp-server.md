# BMS MCP server (single-admin AI agent)

BMS exposes a secure [Model Context Protocol](https://modelcontextprotocol.io)
server inside the existing Next.js app — no new container, database, service,
or port. The Hermes agent (reached by the administrator over Telegram)
connects to it, reads business data across **all stores**, manages media
library assets within a narrow allowlist, and *proposes* product content /
media changes. Proposals become `ApprovalRequest`s in the
[approval engine](../architecture/approvals-engine.md); an authenticated BMS
administrator approves or rejects them in the BMS approval interface, and
only then do the existing BMS commands run.

Normative tool contract: [mcp-tools.md](./mcp-tools.md).

## Access model: single administrator, API-key authenticated

- The agent is intended for **one administrator**. Whoever is authorized to
  access the Telegram bot (controlled entirely by Hermes/Telegram
  configuration, outside BMS) can use the agent with the same capabilities.
- **BMS does not identify Telegram users.** There is no Telegram-ID
  registration or mapping in BMS, no per-user permissions, no signed
  identity assertions, no assertion nonce store, and no BMS user account
  for the agent. MCP tool arguments never contain Telegram IDs or BMS user
  IDs, and nothing in BMS trusts or needs them.
- BMS authenticates the *integration itself* with one dedicated service API
  key. The key opens only the explicitly registered tools below — never
  arbitrary database, SQL, Prisma, filesystem, or shell access.

## Endpoint and transport

| Item | Value |
| --- | --- |
| URL | `POST /api/mcp` on the BMS origin (TLS terminated by the existing reverse proxy) |
| Transport | Streamable HTTP, **stateless**, JSON responses (`enableJsonResponse`) |
| SDK | `@modelcontextprotocol/sdk` `WebStandardStreamableHTTPServerTransport` |
| Sessions | none — a fresh server per request; pending approvals live in PostgreSQL |

The route handler (`src/app/api/mcp/route.ts`) is a thin transport adapter:
authenticate → rate-limit → build server → handle. All logic lives in
`src/features/agent/` and delegates to existing feature application services
through their server barrels.

Every tool result uses the stable envelope, as both text content and
`structuredContent`:

```json
{ "success": true, "data": { "...": "..." }, "request_id": "..." }
{ "success": false, "error": { "code": "FORBIDDEN", "message": "..." }, "request_id": "..." }
```

Error codes: `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`,
`VALIDATION_ERROR`, `APPROVAL_REQUIRED`, `APPROVAL_EXPIRED`,
`APPROVAL_ALREADY_USED`, `PROPOSAL_CONFLICT`,
`RESOURCE_VERSION_CONFLICT`, `RATE_LIMITED`, `INTERNAL_ERROR`. Errors never
contain stack traces, secrets, or credentials; unknown failures collapse to
`INTERNAL_ERROR`.

## Authentication

Header `Authorization: Bearer <key>` (or `x-bms-agent-token`), compared in
constant time via SHA-256 digests against `BMS_AGENT_API_KEY`.
`BMS_AGENT_API_KEY_PREVIOUS` is also accepted while a rotation window is
open. Missing/invalid credentials get `401 UNAUTHENTICATED` before any tool
runs; if `BMS_AGENT_API_KEY` is entirely unconfigured the endpoint answers
`503` (disabled). The key is server-side only: never exposed to browsers,
never returned in tool responses, never logged.

### Key rotation

1. Generate a new key; set `BMS_AGENT_API_KEY_PREVIOUS` to the current key
   and `BMS_AGENT_API_KEY` to the new one; redeploy.
2. Switch Hermes to the new key; verify a `tools/list` call.
3. Clear `BMS_AGENT_API_KEY_PREVIOUS`; redeploy.

### Rate limiting

Per-actor fixed-window limiting (in-memory per instance):
`BMS_MCP_RATE_LIMIT_PER_MINUTE` (default 120, clamped ≤ 10000). Excess
requests get `429 RATE_LIMITED`.

## Authorization: three enforced layers

Tool descriptions are documentation, never authorization. Every call is
checked, in order:

1. **Service credential** (above).
2. **Central capability ceiling** — `TOOL_CAPABILITIES` in
   `src/features/agent/domain/capabilities.ts` maps every tool to exactly
   one capability; the MCP server's `wrap()` rejects any call whose tool
   has no enabled capability *before the tool body runs*. Capabilities:
   `orders.read`, `products.read`, `customers.read`, `purchases.read`,
   `inventory.read`, `sales.read`, `approvals.read`,
   `products.propose_content`, `products.propose_media`, `media.list`,
   `media.view`, `media.search`, `media.upload`, `media.rename`,
   `media.move`, `media.folder_manage`, `media.batch`.
3. **BMS service permissions** — tool services run as a synthetic in-memory
   actor (no database user; deliberately **not** a super-admin) carrying
   only the read/propose permissions the fixed query set needs. Underlying
   BMS queries and commands re-check their own rules from there.

The service key can **never** approve or execute its own proposals: there
is no approval-decision tool on MCP at all. Decisions are made by an
authenticated administrator through the BMS approval interface
(`/approvals`, normal BMS session authentication and the
`approvals.approve` permission), where the engine's four-eyes rule (no
self-approval by authenticated BMS users), hash binding, version checks,
and permission re-checks apply unchanged.

## All-store reads

The agent reads business data across **every store** — orders, products,
customers, purchases, and inventory — with no restriction from staff store
assignments or any globally selected store. Implementation rules:

- Existing application queries are reused through feature server barrels;
  there is no generic query tool.
- Report filters are passed explicitly (all stores by default; an optional
  `storeId` narrows voluntarily).
- Inventory visibility resolves against an actor whose store roles cover
  every non-deleted store (built per request from the live store list), so
  inactive-store historical balances and movements stay readable; ordinary
  BMS inventory pages keep their own active-store scopes.
- Validated filters, bounded pagination, and maximum result sizes on every
  tool. Ordinary BMS permissions and staff behavior are unchanged.

Reads include pricing and cost information (the agent serves the
administrator), order financials (collectables, collections, charges), and
customer contact/delivery details. Authentication secrets are never
exposed: customer projections contain no password hashes, session tokens,
or credential material, and no tool returns them.

## Product writes: proposal + approval only

The agent may *prepare* updates to every editable product and
existing-variant catalogue field **except** the following groups, which are
always rejected explicitly (never stripped, never silently ignored):

- **Pricing** — selling/discount/regular/promo prices, variant prices,
  price rules.
- **Cost** — base cost, current cost, variant/stock-item/historical cost.
- **Identifiers** — base/variant SKU, barcode/EAN/UPC/GTIN.
- **Attributes** — product attributes, assignments, variant attribute
  combinations.
- **Category** — category assignment and hierarchy.

Permitted proposal tools (each creates one `ApprovalRequest` per action
type, holding one or more items — see *Multi-product proposals* below):

| Tool | Fields |
| --- | --- |
| `prepare_product_content_update` | title, short description, description, SEO title/description, social title/description/image, specifications, tags, and additional details (weight, dimensions, capacity, strap drop, country of origin, warranty) |
| `prepare_product_media_update` | primary image, gallery (with order + alt text) |
| `prepare_product_classification_update` | brand (assign/clear), featured flag |
| `prepare_product_status_update` | activate / deactivate (never archive) |
| `prepare_product_stock_policy_update` | product + variant low-stock thresholds |
| `prepare_product_variant_media_update` | variant image, variant active flag (never SKU) |

Every prepare tool (and every approval handler) uses **strict schemas** —
unknown or forbidden keys are rejected at the MCP boundary with a
validation error, and mixed payloads containing any forbidden field fail
whole, even inside a batch item or a nested variant input. Execution
handlers build an explicit allowlisted command input; agent payloads are
never spread into catalogue commands. There is no product/variant
create-or-delete tool and no inventory mutation tool.

Workflow: `agent request → validate → prepare proposal → preview → submit
ApprovalRequest → administrator approval (previewed, individually or in
bulk) → revalidate (hash, version/fingerprint, permissions) → execute
existing BMS command → record result`. The approval engine remains the
enforcement boundary; see [approvals-engine.md](../architecture/approvals-engine.md).

### Multi-product proposals

Batch forms accept `items: [...]` (≤ 25 per MCP call; the engine allows
≤ 50) and create **one** `ApprovalRequest` per action type holding many
items — each item retains its product/variant id, payload, snapshot,
preview, expected version/fingerprint, proposal hash, and status (no
separate batch model). All items are validated before anything is
persisted: if any item is invalid, the whole call fails and **no** request
is created. Duplicate products (or variants) inside one batch are
rejected. Status batches split into at most two requests (activate /
deactivate) after pre-reading, so already-active/archived products never
produce no-op approvals.

### Preview and bulk approval

Every proposal carries a preview captured at proposal time: product
title/ID/SKU, changed fields with current vs proposed values, current and
proposed primary image, gallery before/after (with alt text and source
metadata), and — for external images — licence warnings. The administrator
inspects the exact immutable proposal in `/approvals/<reference>` before
deciding; what executes is byte-identical to what was previewed.

Bulk approval: on the detail page, pending items can be selected with
checkboxes (the selection count and each product's identity are shown),
then approved or rejected together; approve-all / reject-all for a request
also exist. Each item keeps its own status and execution result; items
that conflict, expire, or fail execution are reported per item and never
mark neighbours successful. Unselected items are never decided.

Cross-request bulk decisions: the queue page (`/approvals`) lets an
approver tick pending items across many requests and approve/reject the
selection in one action. The server re-validates each request (permission,
four-eyes, expiry, hash, item status) and reports every selected item as
**decided** or **skipped** with a specific reason (expired, already
decided, not part of the request, four-eyes, permission, concurrent
change). Unselected items are never touched.

## Media library operations

Direct (no approval workflow, because no product record changes), via
dedicated tools only — no generic media action exists:

| Tool | Operation |
| --- | --- |
| `list_media` | Browse media (folder/query/MIME filters, pagination) |
| `search_media` | Search by filename, original filename, or folder name |
| `list_media_folders` | Folder tree with per-folder counts |
| `get_media_folder` | Inspect one folder (breadcrumbs, subfolders, counts) |
| `get_media` | Full public metadata + references for one file |
| `view_media` | Actual image content (MCP image block ≤4 MB) or URL + limitation |
| `search_product_images` | Library matches + external licence-aware candidates |
| `create_media_folder` | Create a folder |
| `upload_media` | Upload a file's actual bytes (base64) through the existing validated pipeline; retry-safe dedupe |
| `upload_media_batch` | Upload 1–10 files' bytes with per-file outcomes |
| `upload_media_from_url` | Import an external http(s) URL through the existing SSRF-safe importer |
| `move_media` | Move 1–50 assets to another folder |
| `rename_media` | Rename a file (storage object moves; references rewritten) |
| `rename_folder` | Rename a folder (subtree paths/references rewritten) |
| `media_batch` | Multiple operations in one call, with `$operation_id` references between them |

Granular media permissions are enforced inside every media tool body on
the agent actor — `media.read` (browse/inspect/view), `media.write`
(upload), `media.rename` (rename files), `media.move` (move files),
`media.folder_manage` (create/rename folders) — configured via
`BMS_AGENT_MEDIA_PERMISSIONS` (unset = all five; empty = none; the legacy
umbrella `media.edit` expands to rename+move+folder management; no
deletion-class key can be granted). No category implies another, and
`media_batch` re-checks the permission for every operation it contains.

Explicitly **not** available, by design: delete/trash/permanent-delete
assets or folders, empty recycle bin, restore, copy, folder moves,
metadata edits, settings/provider changes, migration, reference rebuilds,
or any maintenance/cleanup operation. There is no delete tool in the
catalogue. (File/folder **rename** and file **move** ARE available — see
the table above — through the same Media Manager services the UI uses.)
Uploads enforce the existing MIME/extension allowlists, content-signature
verification (extensions alone are never trusted), and size limits, and
uploading new media never deletes the old media. Changing a product's
primary image never deletes the previously selected asset.

## Image discovery workflow

1. `search_product_images` returns existing library matches **and**
   external candidates from a licence-aware provider (Openverse; no
   Google Images scraping, no deprecated Google APIs). Each candidate
   carries its URL, source page URL, provider, creator attribution, and
   the licence the source reports — **always labelled unverified**; BMS
   never claims commercial-use permission without evidence.
2. The agent selects candidates and imports them with
   `upload_media_from_url` (existing SSRF/DNS/redirect/size/signature
   protections intact).
3. The agent prepares a media proposal (`prepare_product_media_update`)
   carrying the source/attribution/licence metadata onto the immutable
   payload.
4. An administrator previews (including licence warnings) and approves;
   execution applies the gallery/primary through `updateProductMedia`.
   No product reference changes before approval; no media is deleted at
   any stage.

## Environment variables

Minimal set (see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `BMS_AGENT_API_KEY` | Dedicated MCP service credential (required; endpoint disabled when empty) |
| `BMS_AGENT_API_KEY_PREVIOUS` | Outgoing key accepted during rotation (optional) |
| `BMS_MCP_RATE_LIMIT_PER_MINUTE` | Per-actor request budget (default 120) |
| `BMS_APPROVAL_TTL_HOURS` | Approval proposal lifetime in hours (default 72, clamped 1–720) — approval-engine configuration |

There is intentionally no `BMS_AGENT_USER_ID` and no assertion secret:
the agent has no BMS user account and BMS performs no Telegram identity
verification.

## Deployment (Dokploy Compose)

`compose.yaml` passes the four variables above into the existing `app`
service environment. No new service, port, container, network, or database
is added; PostgreSQL and Redis configuration is untouched. Set the values
in the deployment environment (Dokploy secrets), redeploy, then point
Hermes at `https://<bms-origin>/api/mcp`.

## Hermes configuration (conceptual)

```jsonc
{
  "mcpServers": {
    "bms": {
      "url": "https://<bms-origin>/api/mcp",
      "transport": "streamable-http",
      "headers": { "Authorization": "Bearer <BMS_AGENT_API_KEY>" }
    }
  }
}
```

Approval prompts shared with the administrator should include the exact
reference (`APR-…`) and the preview from `get_pending_approval` — the
decision itself happens in BMS, never in chat.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `503 INTERNAL_ERROR` "endpoint is disabled" | `BMS_AGENT_API_KEY` unset | Configure env (above) |
| `401 UNAUTHENTICATED` on every call | wrong/rotated key | Check rotation state both sides |
| `FORBIDDEN` from a tool | capability or underlying BMS permission | Adjust deployment config/code — tool descriptions never authorize |
| `VALIDATION_ERROR` on prepare | unknown/forbidden field, or empty change | Send only allowlisted fields |
| `RESOURCE_VERSION_CONFLICT` / item `CONFLICTED` | product changed after proposal | Re-propose against current data; never force |
| `APPROVAL_EXPIRED` | proposal older than `BMS_APPROVAL_TTL_HOURS` | Create a fresh proposal |
| `429 RATE_LIMITED` | per-minute budget exhausted | Slow down; raise `BMS_MCP_RATE_LIMIT_PER_MINUTE` if legitimate |
| External image candidates empty | provider unreachable/rate-limited | Library results still return; retry later |
| Connection resets | TLS/proxy or origin allowlist | MCP is plain Streamable HTTP POST; ensure the proxy forwards `/api/mcp` with JSON bodies intact |
