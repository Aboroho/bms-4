# Spreadsheet automation engine — technical reference

**Audience:** developers maintaining the order→spreadsheet sync engine.

This documents the configurable row-generation engine behind order→spreadsheet sync: what it computes, how worksheets keep their structure, and what you must touch to add a module, a function, or a new row mode. Everything below describes the code at the current commit; file paths are real.

Related documents:

- `docs/developer/ecommerce-api-internals.md` — the wider Ecommerce API internals.
- `docs/architecture/dependency-rules.md` — repository-wide layering rules.
- In-app: the **Guide** button in the spreadsheet-sync manager and destination editor (plain-language user documentation generated from the function/field registries).

---

## 1. Why the engine exists

Legacy sync wrote exactly one row per order: fixed columns, one matching column (`order.code`), one-row-per-order forever. The engine generalises this to **configurable row generation** while keeping every existing worksheet byte-compatible:

| Legacy | Engine |
| --- | --- |
| One row per order, hard-coded | Modes: per order, per line item, per unit, or custom groups of templates |
| `{{a.b}}` one-dot fields, newline-aggregated item lists | Cell templates with loops (`{{#each path}}`), conditions (`{{#if}}`), 17 functions, repeating text |
| Row identity = last-synced order code | Irreversible row keys in a reserved hidden key column |
| Insert = append at bottom | Structural inserts at the correct position; owned rows updated/moved/removed in place |

**Non-negotiable invariants** (enforced in code, not convention):

1. **Privacy.** Generated-row keys store only an irreversible hash of `sourceRecordId + templateId + scope` (see §4). Orders DB ids and emails never appear in any cell.
2. **No formulas.** Every value write uses `RAW` `valueInputOption`. A user string starting with `=` lands literally; the engine never writes `USER_ENTERED`.
3. **Backward compatibility.** Destinations created before the engine have `keyColumnIndex = NULL` and `rowGeneration = NULL` and keep running the legacy path untouched. The migration is forward-only and additive (`20261231130000_order_spreadsheet_engine_config`).
4. **Bulk efficiency.** All cell writes go through `values.batchUpdate`; structural inserts/deletes are one `sheets.batchUpdate` per operation (never one request per cell or per row).
5. **No unowned deletion.** Rows are deleted only when the key column proves BMS wrote them. Content that matches an order but lacks a key cell is an `UNOWNED_MATCHING_ROW` conflict — reported, never touched.
6. **The order save path is never blocked.** Sync runs from an outbox through a worker; the UI can only drain the queue on demand.

---

## 2. Where the code lives

| Concern | Path |
| --- | --- |
| **Engine domain (module-agnostic)** | `src/features/spreadsheet-automation/` |
| Template language renderer | `.../domain/expression/` (functions registry: `functions.ts`) |
| Row generator + worksheet config | `.../domain/row-generator.ts`, `.../domain/worksheet-config.ts` |
| Column/geometry policy + limits | `.../domain/column-policy.ts` |
| **Orders adapter (the first module)** | `src/features/order-spreadsheet-sync/domain/orders-adapter.ts`, `.../domain/order-snapshot.ts` |
| **Sheet contract (batch ops)** | `src/features/order-spreadsheet-sync/application/spreadsheet-contract.ts` (fake-HTTP tested) |
| **Executor (reconcile + apply)** | `src/features/order-spreadsheet-sync/application/services/engine-sync.ts`, worker: `.../services/sync-worker.ts` |
| **Application layer (save/preview/profile)** | `.../application/commands/save-destination.ts`, `.../application/queries/preview-engine-worksheet.ts`, `.../application/queries/get-profile.ts` |
| **Wire schemas (client/server boundary)** | `.../schemas/order-spreadsheet-sync.schema.ts` (`normalizeRowGenerationInput`) |
| **UI workbench** | `.../ui/components/`: `row-generation-editor.tsx`, `engine-preview-panel.tsx`, `mapping-editor.tsx`, `spreadsheet-manual-dialog.tsx`, `destination-editor.tsx`, `spreadsheet-sync-dialog.tsx` |
| **Migration** | `prisma/migrations/20261231130000_order_spreadsheet_engine_config/` |

Cross-feature rule: client code may import from `spreadsheet-automation` only through `order-spreadsheet-sync/shared.ts` (the architecture check enforces this).

---

## 3. Configuration model

A destination is an engine destination iff `keyColumnIndex IS NOT NULL`. The wire config (`WorksheetPlanConfig`) is:

```
{ worksheetId, worksheetTitle, headerRow, dataStartRow, matchingColumnIndex, keyColumnIndex, rowGeneration }
```

`rowGeneration` is canonical `{ mode, templates[] }`. Each template:

```
{ id, label, source: { kind: 'record' } | { kind: 'collection', path }, unitExpression?, mappings[] }
```

- `source.kind = 'record'` → one row per order. `source.kind = 'collection'` with `path: 'order.items'` → one row per line item.
- `unitExpression` (e.g. `item.quantity`) → one row per **unit**: the item expands to N rows.
- `mode` (RECORD/ITEMS/UNITS/CUSTOM) is UI sugar; the canonical template list is what executes.
- Legacy destinations map to `legacyRowGeneration(mappings)` → a single RECORD template with id `tLegacy`.

Template ids are stable (`^[a-zA-Z][a-zA-Z0-9_-]{0,39}$`) and **never regenerated on edit** — they are part of row identity, so renaming or reordering a template must not orphan existing rows.

### Limits (all enforced in `worksheet-config` / `column-policy`)

| Limit | Value |
| --- | --- |
| Template text | 4 000 chars · expression 600 chars · nesting depth 20 · `#each` 2 · `#repeat` nesting 1 |
| Repeat count | 500 per cell |
| Row templates | 10 per worksheet |
| Rows per item | 200 (clamped with a warning) |
| Rows per order | 500 (`ROWS_FULL_ERROR` beyond) |
| Engine steps per order | 20 000 |
| Rows per write operation | 5 000 |
| Key column index | ≤ `ENGINE_MAX_COLUMN_INDEX` (`MAX_COLUMN_INDEX`), ≠ matching column |

`validateWorksheetConfig(config, adapter)` returns plain-language issues; the UI re-runs the exact same function client-side, and `save-destination` re-runs it server-side before any write. Invalid configs (`INVALID_ROW_CONFIG`) are PERMANENT failures that write nothing.

---

## 4. Row identity (the key protocol)

Every row the engine writes carries, in the reserved key column, an irreversible key:

```
bms1|<sourceRecordId>|<templateId>|<scope>
```

- `scope` ∈ `o` (order row) | `i:<itemId>` (item row) | `u:<itemId>:<n>` (unit row).
- The key is hashed (`parseRowKey` accepts only this shape); it never starts with `=`, contains no emails or DB ids beyond the irreversible hash, and is written with the same RAW batch as the row values.
- **Ownership** is decided solely by `parseRowKey(keyCell)` matching the current `sourceRecordId`. There is no content-based ownership pass: a row whose content matches an order but whose key cell is empty or foreign is **not ours** — reconcile reports `UNOWNED_MATCHING_ROW` and writes nothing until someone resolves the sheet.
- Blank rows *with* a valid key (e.g. a crash left an inserted-but-unpopulated span) are adopted: the executor converts the planned insert into an update that also rewrites the key cell. This is the crash-recovery path.

---

## 5. Execution pipeline (`engine-sync.ts`)

`syncDestinationWithEngine` runs per destination on every worker tick:

1. **Validate** the persisted config (`INVALID_ROW_CONFIG` → PERMANENT, nothing written).
2. **Generate** rows from the order snapshot (`GENERATION_FAILED` on engine errors; > 500 rows fails the order with `ROWS_FULL_ERROR`).
3. **Read** the worksheet span (header + data + key column) — RAW, trimmed.
4. **Reconcile** planned rows against the sheet: unchanged / update / delete / insert / conflicts (`UNOWNED_MATCHING_ROW`, `DUPLICATE_OWNED_ROW` → CONFLICT outcome, nothing written).
5. **Apply**, in this order: batched cell updates → owned-row deletes (DESC, one batched structural op) → inserts (ASC, one structural op; insertion point = `dataStartRow − 1 + sequenceIndex − appliedCount`) → key-verify → populate batch. `ENGINE_LAYOUT_DRIFT` (non-empty key at a planned final row) is RETRYABLE.
6. Outcome is logged (`SUCCESS/FAILURE/CONFLICT`) with operation counts only — **no cell values or user content in logs**.

Reads and structural writes are the two batched sheet ops in §12 of the contract: `insertRows`/`deleteRows` each issue a single `:batchUpdate` with `dimension: ROWS`, `endIndex` exclusive, rows ordered as given. Insertion writes **no values** (a later populate pass fills cells) so an interrupted sync can never half-write a formula-looking value.

---

## 6. Application layer & wire boundary

- **`save-destination`**: accepts `keyColumnIndex` + `rowGeneration` (wire shape). Engine configs are normalized (`normalizeRowGenerationInput`, shared with the preview) and validated against the Orders adapter before write; `mappings` are stored as `[]` for engine destinations (the templates own every cell). Mapping changes bump `configVersion`. Legacy inputs keep the exact legacy validation and storage path.
- **`preview-engine-worksheet`** (server action `previewEngineWorksheetAction`, permission `orders.spreadsheet.manage`): read-only. Runs the **same** generator + reconciler + reader as the worker against a sample order and the live sheet, and returns a render-ready result: columns, header cells, per-row kind (`unchanged/update/delete/insert/other/empty`), cell values with `isKey/isMatching/multiline`, insertion point, summary, warnings, conflict messages, and up to 5 sample orders. The UI preview therefore never drifts from what the worker will do.
- **`get-profile`**: the destination view carries `keyColumnIndex: number | null` and `rowGeneration: WorksheetRowGeneration | null` (`null` = legacy); malformed persisted JSON parses to `null` rather than throwing.
- **Schemas** (`order-spreadsheet-sync.schema.ts`): the wire row-template shape is `{ id, label, sourceKind: 'record'|'collection', collectionPath?, unitExpression?, mappings[] }`; `normalizeRowGenerationInput` converts wire → canonical and is the single funnel used by both save and preview. **Run it before `validateWorksheetConfig`** — the canonical `source` object does not exist on the wire shape.

---

## 7. UI workbench

- **`row-generation-editor.tsx`** — friendly mode picker ("One row per order / per item / per unit / custom row groups") over the canonical template list; per-template source + quantity handling, label/reorder/remove, add up to `MAX_ROW_TEMPLATES`; each template embeds a `MappingEditor` with the per-item field group and the function catalogue; per-template issues come from the same `validateWorksheetConfig`.
- **`mapping-editor.tsx`** — drag-or-tap field chips, extra field groups (per-item fields appear only for collection-sourced templates), function chips that insert call skeletons at the caret with signature + example tooltips.
- **`engine-preview-panel.tsx`** — debounced (450 ms, sequence-guarded) spreadsheet-like preview: column letters, header row, row numbers, kind badges, insertion-point marker, multiline cells, sample-order switcher, conflict/warning banners. Desktop grid + mobile cards.
- **`spreadsheet-manual-dialog.tsx`** — the user manual ("Guide"): walkthrough sections, before/after tables (cell vs item rows vs unit rows, TS-02 repeat example, ORD-50 insert example), conditions/functions table **generated from `SPREADSHEET_FUNCTIONS`**, preview + troubleshooting. Rendered from the manager and the destination editor.
- **`destination-editor.tsx`** — engine mode (key-column picker, mode editor, engine preview) with the legacy one-row-per-order flow byte-identical when the mode is "One row per order". The mode picker is always visible; legacy is an explicit mode, not a hidden default.
- **`spreadsheet-sync-dialog.tsx`** — manager: destinations grouped under their workbook, Guide button, queue controls.

---

## 8. Adding a new module (adapter contract)

To sync a second module, implement the adapter surface in that feature's `domain/`:

```ts
{
  moduleId, moduleName,
  fields: SpreadsheetModuleField[],      // order-level fields for the mapping UI
  collections: [{ path, alias, fields }],
  matchingFieldPath,                     // e.g. 'order.code'
  collectionSummaryFields?,              // for the UI hint
}
```

plus a context builder returning `{ sourceRecordId, record, collections }` where each collection map is LOCAL-keyed (`__id` + `__collection:<path>` arrays). The engine, executor, and UI are module-agnostic; only the adapter, the save/preview wiring, and permission strings are per-feature. The Orders adapter reuses the legacy 48-field list verbatim so the mapping UI does not change for legacy users.

---

## 9. Testing the engine

- **Unit**: `tests/unit/spreadsheet-expression.test.ts` + `tests/unit/spreadsheet-rows.test.ts` (renderer, generator, config validation), `tests/unit/orders-spreadsheet-adapter.test.ts` (adapter snapshot + context), `tests/unit/order-engine-sync.test.ts` (executor end-to-end on a fake sheet: reconcile, blank-adoption crash recovery, structural batching, row budget), `tests/unit/order-spreadsheet-google-sheets.test.ts` (legacy + engine service paths).
- **Contract**: `tests/unit/orders-spreadsheet-adapter.test.ts` §12 batch-op scenarios — every structural op is exactly one batched HTTP request against a fake transport.
- **UI**: `tests/ui/spreadsheet-engine-components.test.tsx`, `tests/ui/spreadsheet-destination-editor.test.tsx`, `tests/ui/order-spreadsheet-mapping-editor.test.tsx` — run with `npx vitest run --config vitest.ui.config.mts` (the default vitest config covers `tests/unit/**` only).
- Fake-sheet gotchas: seed grids must have the header row at grid index 0; `updateRow` null-densifies; a row-budget test needs **> 500** generated rows (a single clamped item is exactly 500 → warning, not error).
