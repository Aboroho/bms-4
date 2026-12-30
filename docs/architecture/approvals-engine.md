# Approval engine

BMS has a reusable, feature-independent approval engine for changes that an
agent or automation proposes but a human must authorize before anything
mutates. The engine owns *proposals, decisions, and execution bookkeeping*
only — the actual business change always runs through the owning feature's
existing commands, with their existing validations and permissions.

Today exactly two handlers are registered:

| Action type | Handler | Delegates to |
| --- | --- | --- |
| `product.update_content` | catalogue content fields (title, descriptions, SEO/social, specifications, tags) | `updateProductContent` |
| `product.update_media` | primary image + ordered gallery (max 12, alt text, source metadata) | `updateProductMedia` (+ safe media import at execution) |

There is deliberately **no generic database-mutation handler** and no way to
propose price, cost, SKU, stock, status, supplier, order, inventory, or
purchase changes through this engine.

## Code layout

```
src/features/approvals/
  domain/          errors (stable codes), canonical hashing, handler contract, status derivation
  infrastructure/  sha256, config (TTL/batch bounds, execution lease/attempt budget), handler registry, handlers (content, media + URL classifier, classification, status lifecycle, stock policy, variant media)
  application/     create, decide, apply, queries, audit, expiry, request store
  schemas/         wire-level zod schemas
  server/actions.ts  admin-UI server actions (globalAction-guarded)
  server.ts        server barrel (importing it registers the built-in handlers)
  shared.ts        client-safe view types
src/app/(dashboard)/approvals/        queue page + per-reference review page
src/app/api/mcp/                      MCP endpoint (see docs/integrations/mcp-server.md)
```

Cross-feature rule (unchanged): other features consume approvals only through
`@/features/approvals/server`; the approvals feature consumes catalogue/media
only through their server barrels.

## Data model

Defined in `prisma/schema.prisma`, migrated by
`prisma/migrations/20261230020000_approvals_agent` (additive only — enums,
four tables, indexes, foreign keys; no existing tables touched):

- **`ApprovalRequest`** — one proposal batch. Human reference
  (`APR-YYYYMMDD-XXXXXX`, unique), feature, action type, source
  (`AGENT | APPLICATION | API | SYSTEM`), requesting actor, status, expiry,
  decision/completion timestamps, idempotency key, correlation id, metadata.
- **`ApprovalItem`** — one proposed change inside a request: target
  entity type/id, immutable proposed payload (JSON), original snapshot,
  handler preview, expected version + expected fingerprint, canonical
  proposal hash, item status, deciding/applying actors, execution result,
  failure code/reason. It also carries the **execution claim**: an attempt
  token (fencing), attempt start time, attempt count, and lease expiry —
  see *Execution recovery* below.
- **`ApprovalEvent`** — append-only audit trail (`REQUEST_CREATED`,
  `ITEM_APPROVED/REJECTED`, `BATCH_APPROVED/REJECTED`, `REQUEST_EXPIRED`,
  `REQUEST_CANCELLED`, `APPLICATION_STARTED/SUCCEEDED/FAILED`,
  `VERSION_CONFLICT`, `PERMISSION_DENIED`, `EXECUTION_RECLAIMED`,
  `EXECUTION_UNCERTAIN`).
> The migration initially also contained an `AgentAssertionNonce` table for
> signed Telegram identity assertions. The corrected single-admin agent
> model (see the MCP doc) authenticates one service API key and performs no
> Telegram identity verification in BMS, so that table was removed from the
> schema and from the not-yet-deployed migration before first deployment.
> Agent-created requests record `requestedById = "bms-agent"` with label
> "BMS Agent (MCP)" — a synthetic audit identity, not a BMS user account.

## Lifecycle and state transitions

Request status is *derived* from item states in one place
(`domain/status.ts`); `EXPIRED` and `CANCELLED` are set explicitly and are
terminal. Item statuses flow:

```
PENDING ──approve──► APPROVED ──apply──► APPLYING ──► APPLIED
   │                    │                                ├─► FAILED
   └──────reject────────┴──────────────► REJECTED       └─► CONFLICTED
```

Derived request status: any `APPLYING` → `APPLYING`; undecided items with
some approved → `PARTIALLY_APPROVED`; all decided → `APPROVED` (approved but
not applied), `APPLIED`, `PARTIALLY_APPLIED` (some applied + some
failed/conflicted), `FAILED` (every approved attempt failed), or `REJECTED`
(none approved). Batches are partially decidable per item; a whole-request
reject also covers approved-but-not-yet-applied items.

## Invariants (enforced server-side, never in the UI)

1. **No mutation before execution.** Creating or approving a proposal never
   changes the target entity. Handler `validate()` only reads.
2. **Immutability.** A decided proposal cannot be edited. Changing anything
   means cancelling the old request and creating a new one (new hash, new
   approval). There is no update path for payloads.
3. **Hash binding.** Each item stores a SHA-256 hash over the canonical
   proposal (action, target, payload, snapshot, expected version,
   fingerprint). The hash is re-verified at decide time and again at apply
   time; a mismatch is a hard failure.
4. **Concurrency protection.** Handlers capture the entity `version` and a
   fingerprint of the relevant fields at proposal time. Execution
   re-verifies both; if the entity changed meanwhile the item ends
   `CONFLICTED` (`VERSION_CONFLICT` event) and newer data is never
   overwritten.
5. **Four-eyes.** The requesting actor can never decide or execute their own
   proposal — checked on both decide and apply. (The agent service identity
   is a requester, so it can never self-approve.)
6. **Permission re-checks at execution.** Deciding requires
   `approvals.approve`; applying additionally requires the handler's own
   permissions, checked against the *current* actor at apply time. Revoked
   permissions block execution and record a `PERMISSION_DENIED` event.
   Admin/super-admin bypasses inside BMS permission checks do **not** widen
   the MCP agent's capabilities (see the MCP doc): the MCP service key has
   no decision tool at all, and agent proposals are decided by
   authenticated administrators in this UI under normal BMS permissions.
7. **Atomic one-time execution.** Applying claims the item with an atomic
   `APPROVED → APPLYING` update; exactly one concurrent caller wins. The
   handler runs outside the claim transaction (no external I/O inside
   approval transactions); finalization records `APPLIED/FAILED/CONFLICTED`.
   Re-applying returns the stored outcome — retries are safe and never
   double-apply.
   **Fencing:** the claim stamps a random attempt token, the attempt count,
   and a lease expiry (`EXECUTION_LEASE_MS`, default 10 min). Only the
   token holder may finalize — a superseded worker's finalize is a no-op
   that changes nothing and emits no events.
8. **Expiration.** Requests expire after a configurable TTL
   (`BMS_APPROVAL_TTL_HOURS`, default 72, clamped 1–720). Expiry is applied
   lazily on every load and by a bounded sweep when the queue is listed.
   Expired requests cannot be decided or applied.
9. **Idempotent creation.** An idempotency key scoped to the requesting
   actor replays the original request; reuse by a different actor is
   rejected.
10. **Bulk decisions.** Administrators may select multiple pending items
    and approve/reject exactly that selection (`approveApprovalItems` /
    `rejectApprovalItems`): eligible pending items are decided together
    under the same guards; ineligible selected items are reported as
    skipped with reasons; unselected items are never touched. The review
    UI shows the selection count and each item's product identity before
    confirming. Each item keeps its own status and execution result.
    **Cross-request bulk** (`decideSelectionsAcrossRequests`, queue UI):
    selections spanning up to 20 requests are decided with the same
    per-request guards, returning an exact decided/skipped report
    (expired, already-decided, not-part-of-request, four-eyes, permission,
    concurrent). Whole-request rejection additionally verifies the
    conditional-update row count: it aborts with **no** audit events if the
    transition matched zero rows (e.g. a losing concurrent reject).
11. **Full audit.** Every transition writes an `ApprovalEvent` in the same
    transaction as the state change; history is queryable per request
    (`getApprovalHistory`) and shown on the review page. Audit events are
    only written for transitions that actually happened.

## Execution recovery

An `APPLYING` item whose lease expires (worker crash, deploy, timeout) is
never blind-reset or blind-rerun. Recovery (`recoverStaleExecutions`,
bounded sweep, plus lazy reclaim when execution is requested again for a
stale item) reclaims the item back to `APPROVED` — recording an
`EXECUTION_RECLAIMED` event — **only if all** of the following hold:

- the proposal hash still verifies,
- the handler's `assertStillCurrent` probe confirms the target still
  matches the approved snapshot,
- the attempt budget (`MAX_EXECUTION_ATTEMPTS`, default 3) is not exhausted,
- the request has not expired.

Otherwise the item is marked `FAILED` with `EXECUTION_UNCERTAIN` — the
administrator-intervention state: a human re-checks the catalogue and
creates a fresh proposal if the change is still wanted. Live-lease items
are left untouched, and recovery requires `approvals.approve`.

**Media-import idempotency:** imports performed during execution are
recorded per item (source URL → imported asset) *before* the catalogue
command runs, so a reclaimed attempt reuses the already-imported asset
instead of importing a duplicate.

## Permissions

| Key | Scope | Risk | Purpose |
| --- | --- | --- | --- |
| `approvals.view` | GLOBAL | STANDARD | Read the queue and request details |
| `approvals.approve` | GLOBAL | ELEVATED (depends on `approvals.view`) | Decide and execute proposals |

Handler permissions remain the feature's own keys: `products.content.edit`
(content, classification), `products.media.manage` (media, variant media),
`products.stock_policy.manage` (stock policy), `products.restore`
(activate), `products.archive` (deactivate). The MCP agent identity holds
read + propose permissions only — never decide/execute keys. **Deployment note:** permissions are synced from
the catalogue on deploy (`scripts/seed-permissions.ts` /
`seed-production.ts`) — after upgrading, run the normal permission sync so
existing roles can be granted the new keys.

## Adding a handler (how-to)

1. Write the handler in the owning feature or in
   `src/features/approvals/infrastructure/handlers/`. It implements
   `ApprovalHandler` (`domain/handler.ts`):
   `actionType`, `feature`, `targetEntityType`, `requiredPermissions`,
   `validate(actor, rawPayload) → ValidatedProposal`, and
   `execute(actor, item) → result`.
2. `validate()` must: parse with a **strict** schema that allowlists fields;
   load the current entity through the feature's normal query (respecting
   the actor's visibility); capture snapshot + preview (current vs proposed,
   **complete values** — previews use the shared `classifyChange` helper and
   never truncate); capture `expectedVersion` and a `fingerprint` over the
   fields the change depends on. It must never mutate.
3. `execute()` must: re-load, re-verify version + fingerprint (throw
   `ApprovalConflictError` on mismatch), then delegate to the feature's
   existing command with the executing actor. No direct table writes, no
   new business rules. Agent payloads are **never spread** into commands —
   build an explicit allowlisted input field by field. Handlers may also
   implement `assertStillCurrent` (a read-only probe used by execution
   recovery) and use the execution context to record imported assets before
   mutating, so retries are idempotent.
4. Register it in `infrastructure/handler-registry.ts`. Unknown actions
   fail loudly everywhere (create/decide/apply).
5. Add tests mirroring `tests/integration/approvals-engine.test.ts`:
   no-mutation-before-approval, forbidden-field rejection, conflict on
   stale version, permission re-check, happy-path application.

### Future example — an order-related handler (sketch, not shipped)

A hypothetical `order.update_note` handler would follow the same shape:
strict payload `{ orderId, internalNote }`, snapshot of the current note,
fingerprint over `{ version, internalNote }`, and `execute()` delegating to
the existing order-note command after re-verification. Deliberately absent
anywhere near this engine: order status/payment/line changes, inventory
adjustments/transfers, purchase creation — those need their own domain
design and are out of scope for agent proposals.

## Operating notes

- Queue and review UI: `/approvals` (nav: Administration → Approvals),
  with per-item previews (current vs proposed, primary/gallery before
  after, source/licence metadata and warnings), individual and bulk
  (multi-select) approve/reject, approve-all/reject-all per request, and
  per-item execution.
- Batch creation is bounded (50 items per request); there is no giant
  all-or-nothing transaction — each item applies independently with its own
  outcome.
- Application failures per item are recorded on the item
  (`failureCode`/`failureReason`) and in events; the batch continues.
  Authorization failures throw before anything runs.
