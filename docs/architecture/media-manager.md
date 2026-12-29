# Media Manager architecture

One centralized file/image library for the whole application: folders,
uploads, browsing, preview, rename/move/copy, recycle bin, alt text and
provider-independent URLs. Every general-purpose file or image input in the
app (product gallery and variants, attribute images, rich text, ecommerce
banners and storefront logo, general-settings branding, print-document
logos, user-imported product images) reads and writes through this module.
There is no second upload mechanism: `src/lib/storage` keeps only the legacy
anchors (`uploadDir`, `resolveUpload`, `isValidImageUrl`) needed by
communications attachments and pre-registration local fallbacks.

Reference: [Media Library API](../api/media-library.md).

## Module layout (`src/features/media/`)

Existing feature separation is preserved; the browser never touches
PostgreSQL, the filesystem, or S3.

| Layer | Contents |
|---|---|
| `domain/keys.ts` | Pure rules: storage-key normalization, filename/folder sanitization, URL generation/parsing, MIME maps, magic-byte sniffing. No I/O. |
| `infrastructure/` | `StorageProvider` interface + `LocalStorageProvider` + `S3StorageProvider` + factory. Services depend only on the interface. |
| `application/` | `context` (cached context: provider + URL config + settings), `assets`, `folders`, `library` (DTOs/listing), `references` (authoritative `MediaReference` sync), `register` (backfill), `migrate` (provider switch + recycle purge), `settings-service`, `serving` (canonical/legacy delivery). |
| `schemas/` | Zod contracts for every action and the settings object. |
| `server/` | `actions.ts` (`globalAction` wrappers, permission per operation) and `index.ts` — the feature's public surface. Other features and routes import services from `@/features/media/server`; the architecture checker (`scripts/check-architecture.mjs`) enforces this. |
| `ui/components/` | `MediaManager` (desktop three-pane + mobile touch layout), `MediaPickerDialog` (shared picker), `MediaViewer`, `media-upload.ts` (XHR helper with progress), `media-settings-form.tsx`. `media-explorer.tsx` holds the shared explorer blocks both surfaces use (`useMediaListing` hook, breadcrumbs/thumbnails/view-toggle, stored view preference); `media-actions.tsx` defines the manager's item actions centrally (preview/rename/cut/copy/paste/move/copy-to/copy-url/download/delete), permission-gated through injected deps. The picker deliberately exposes no management actions. |

## Storage providers

`StorageProvider` offers `put` (streamed), `get` (whole or byte-ranged),
`head`, `exists`, `delete`, `copy`, `move`, `createFolder`, `removePrefix`,
`movePrefix`, `copyPrefix`, `listPrefix`, `verify`.

- **Local** (`LocalStorageProvider`): real directories/files under the
  configured root (Docker uses `UPLOAD_DIR=/app/storage`, volume
  `bms_uploads`). Keys are containment-checked and symlinks escaping the
  root are refused. The private `communications/` prefix is excluded from
  library listings (see below).
- **S3-compatible** (`S3StorageProvider`): AWS S3 / R2 / MinIO via
  `@aws-sdk/client-s3`. Folders are logical — records plus key prefixes —
  with a `<folder>/.folder` marker object so empty folders exist.
  Credentials come **only** from environment variables
  (`MEDIA_S3_ACCESS_KEY_ID`, `MEDIA_S3_SECRET_ACCESS_KEY`,
  `MEDIA_S3_SESSION_TOKEN`, falling back to `AWS_*`); they are never accepted
  in settings JSON and never sent to the client.

Switching providers (`migrateMediaProvider`) copies every object, verifies
size and checksum, and only then flips the rows' `storageProvider` and the
active-provider setting. Canonical keys do not change, so URLs survive the
switch. Settings refuse a direct provider switch while live files remain on
the old provider.

## Keys, URLs and aliases

- Canonical storage key: `products/shoes/product-001.webp` (normalized:
  forward slashes, no `..`, no control characters, no absolute paths).
- One centralized generator joins the validated `baseMediaUrl` (default
  `/media`) with the key. Bucket/provider URLs are never exposed.
- Legacy `/api/uploads/...` URLs parse into the same key space.
- Renames and moves write `MediaAlias` rows (`legacyKey → assetId`). Serving
  an alias answers `302` to the canonical URL, so bookmarks, old exports and
  not-yet-synced records keep resolving — including across provider switches.

## Data model

PostgreSQL is authoritative; file contents are never stored in the database,
and the library is never derived by scanning a directory. (Backfill scans
once, explicitly, to register pre-existing files.)

- `MediaFolder` — self-referencing hierarchy (`parentId`, unique `path`),
  audit fields, soft-delete (`deletedAt`/`deletedById`).
- `MediaAsset` — one row per object: `folderId`, unique `storageKey`,
  filename/extension/MIME/size/checksum, library-default `altText`,
  `storageProvider`, soft-delete fields.
- `MediaReference` — authoritative usage: polymorphic
  (`sourceType`/`sourceId`), `fieldName`, stored `url`; unique tuple.
  Reference counts are always computed from these rows — never counters.
- `MediaAlias` — old key → asset, for redirect-compatible renames/moves.

### Reference synchronization

`application/references.ts` syncs references inside the owning entity's
transaction, so counts are never stale:

- catalogue: product create/update/media/variant-media (covers primary,
  gallery, variant images and attribute-value images — `syncVariants` runs
  earlier in the same transaction), product delete (removes
  Product/ProductVariant/ProductAttributeValue rows);
- ecommerce: banner upsert/delete, site settings;
- settings: general branding (post-hoc transaction after the sequential
  settings writes), print-document configuration (`pos.printing_settings`
  AppSetting JSON);
- `User.image` is included in full rebuilds (see limitations).

External URLs are not counted unless imported into the library.
**Alt text:** the library stores a default `altText` per asset; entity alt
text (e.g. product gallery captions) lives on the entity and is never
overwritten by library edits.

Backfill, in order: `registerExistingMediaFiles` creates folder/asset rows
for objects already on disk (or in the bucket) without moving them, then
`rebuildAllMediaReferences` recomputes every reference from current entity
values. Both are exposed as settings-screen actions.

## Operations and failure handling

Storage is not transactional, so services compensate:

- **Upload:** validate (size, extension allow-list, magic-byte sniff vs.
  extension, text plausibility) → write object → insert row; on row failure
  the object is deleted. Duplicate names auto-suffix.
- **Rename/move (asset or folder subtree):** physical move first, then DB
  rewrite + alias rows; on DB failure the physical move is reversed. Inside
  the same transaction, owner references (`references.ts`
  `rewriteOwnerReferencesForRenames`) are rewritten to the new canonical URL
  across every boundary-safe URL pattern (canonical, legacy, unencoded,
  absolute), so stored entity values point at the new location immediately;
  aliases remain as the safety net for anything missed (e.g. exports).
- **Copy:** new object + new `MediaAsset`, zero references (originals and
  their references untouched); folders copy recursively (name gains
  `(copy)`); asset name clashes auto-suffix (`-2`, `-3`, …) instead of
  refusing, so copying into the source folder is safe.
- **Folder move into itself/a descendant** and sibling name conflicts are
  refused before anything moves.
- **Delete:** soft-delete only (“trash”). Trashing or permanently deleting a
  referenced file/folder is refused (`MEDIA_REFERENCED`) with the holdouts
  listed; the server re-checks at permanent-delete time. Restore returns
  items to their original location/structure. Retention is configurable;
  the scheduled purge (`POST /api/media/cron/purge`, `MEDIA_CRON_SECRET`)
  and the manual settings action share `purgeExpiredRecycleBin`.
- **Import from URL:** explicit user action only (no paste-a-URL bypass in
  pickers). SSRF-guarded: http(s) only, no credentials in URL, DNS answers
  that are private/loopback/link-local are refused, redirects (≤3) are
  re-validated, body is streamed with the configured size cap and validated
  like an upload.

## Serving and preview

`serveMediaKey` streams from the active provider with `ETag`/304, single
`Range` support (206/416), and safe headers: inline only for
images/PDF/video/audio/text, download otherwise; `nosniff`; SVG gets a
sandbox CSP so untrusted SVG/HTML can never execute in the app origin.
Trashed assets serve only while referenced. The in-app viewer renders
natively what browsers support (image, PDF, video, audio, escaped text
preview) and falls back to details + download for Office/unsupported types.

## Security model

- Every operation is authorized server-side via `globalAction` guards
  (see permissions); hiding UI controls is never treated as authorization.
- `media.read` = browse/select; `media.write` = upload/create/import;
  `media.edit` = organize/metadata; `media.delete`, `media.restore`,
  `media.permanent_delete`, `media.settings.manage` are ELEVATED. None are
  granted implicitly by product create/edit permissions — picking an image
  for a product still requires the product permission itself.
- Filenames are sanitized server-side; keys are normalized and
  traversal/symlink escapes refused; collision handling is deterministic.
- S3 credentials are env-only; settings validation never echoes secrets.
- **Communications attachments stay private:** they live under the
  `communications/` key prefix and a separate delivery route, keep opaque
  references and per-conversation authorization, and are excluded from the
  public library, listing, registration and prefix operations.

## Settings and environments

Stored as the `media` section of `AppSetting` JSON with safe defaults
(provider LOCAL, base `/media`, 10 MB, 20 files/upload, image/document/media
MIME allow-lists, 30-day recycle retention, auto-purge off) and validated by
Zod on every save. Docker deployment is unchanged (`UPLOAD_DIR=/app/storage`,
volume `bms_uploads:/app/storage`); `.env.example` documents the optional
`MEDIA_S3_*` variables and `MEDIA_CRON_SECRET`.

## Tests

- Unit: key/URL/sanitization/traversal rules, MIME sniffing, local provider
  against a real temp directory (including symlink-escape refusal).
- Integration: both providers (S3 against an in-memory path-style double),
  hierarchy operations, reference lifecycle with real product commands,
  recycle rules, backfill of legacy files, local → S3 migration with URL
  stability.
- UI: manager desktop/mobile, picker single/multi-select, capability-gated
  controls, recycle flows, error states.
- E2E (`tests/e2e/media.spec.ts`): folder → upload → alt text → product
  picker → save → reference count → rename alias → remove references →
  trash → restore → permanent delete, plus the mobile touch layout.

## Limitations

- `User.image` has no in-app write path today (the field is only read in
  sessions); it is covered by full reference rebuilds, not per-write sync.
- S3 is verified against a stub implementing the SDK surface we use; no live
  cloud bucket or Docker volume was exercised in the test environment —
  run `verifyMediaStorage` against the target bucket before migrating.
- `MediaFolder.path` is globally unique including trashed rows; recreating a
  folder with the same path while a trashed namesake exists requires
  restoring or permanently deleting the trashed one first.
- General-settings reference sync runs in a follow-up transaction after the
  (non-transactional) sequential settings writes; a crash between them is
  healed by the next save or a reference rebuild.
