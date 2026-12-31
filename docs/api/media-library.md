# Media Library API

The centralized media library (`src/features/media/`) is the only supported
way to store general-purpose files and images. This document describes every
HTTP route and server action the feature exposes. Architecture, storage
providers, references and security model: [media manager architecture](../architecture/media-manager.md).

Conventions used below:

- **Session** means a signed-in BMS user (dashboard cookie or bearer token).
  The browser never talks to PostgreSQL, the filesystem, or S3 directly.
- Server actions return the standard `{ ok: true, data }` /
  `{ ok: false, error }` envelope and are permission-checked server-side.
- All sizes and counts come from Media settings (`media` AppSetting section),
  never from client-provided limits.
- Error codes mentioned as `MEDIA_*` are `DomainError` codes surfaced in the
  action envelope's `error` string.

## Canonical URLs and storage keys

Files are addressed by a provider-independent storage key such as
`products/shoes/product-001.webp`. The one centralized URL generator joins the
configured base (`BASE_MEDIA_URL`, default `/media`) with the key, so a key
looks the same on local disk and on S3:

```
GET {base}/products/shoes/product-001.webp
```

Legacy `/api/uploads/...` URLs parse to the same key space and keep working;
renames/moves register an alias so old URLs redirect (302) to the canonical
key. Bucket names, provider URLs, credentials and absolute filesystem paths
are never exposed.

## HTTP routes

### `GET /media/{key...}` — canonical file delivery

- **Auth:** session required. Unauthenticated requests are redirected to the
  sign-in page by the dashboard route protection.
- **Path param:** the URL-encoded storage key.
- **Behavior:** resolves the key (then its alias), streams the object from the
  active provider, and answers `ETag`/`If-None-Match` (304), single-range
  `Range` requests (206, 416 on unsatisfiable ranges), and safe content
  headers: inline disposition only for images/PDF/video/audio/text, download
  otherwise; `X-Content-Type-Options: nosniff`; SVG is served with a
  sandboxing CSP so it can never script in the application origin.
- **Responses:** `200` full object · `206` partial · `302` alias → canonical
  key · `304` not modified · `404` unknown/trashed-and-unreferenced key ·
  `416` bad range.
- Trashed files answer `404` unless still referenced (references are normally
  cleared before trashing is allowed, so this is defense in depth).

### `GET /api/uploads/{key...}` — legacy compatibility shim

- **Auth/behavior:** identical to `GET /media/...`. Exists so records written
  before the media library (and older exports/integrations) keep resolving.
  New code must link to canonical `/media/...` URLs.

### `GET|HEAD /media/public/{assetId}` — anonymous public image delivery

- **Auth:** none. Every other decision below is made server-side from the
  database; the request supplies only the asset ID and (trusted) hostname.
- **Config gate:** served only when `MEDIA_PUBLIC_BASE_URL` is set to a valid
  absolute URL (see [Public media configuration](#public-media-configuration)).
  With it unset the route answers `404` — the feature is off.
- **Host gate:** the request host (as delivered by the reverse proxy) must
  match the configured public host exactly (case-insensitive; default ports
  tolerated). Requests arriving on the BMS domain answer `404`, so the same
  deployment can serve `bms.example.com` privately and `images.example.com`
  publicly.
- **Asset gate:** the asset must exist, be **not deleted**, be explicitly
  `PUBLIC` (default for every asset is `PRIVATE`), and its MIME type must
  start with `image/`. Every failing condition answers the SAME uniform
  `404` — the route never distinguishes missing, private, deleted,
  non-image, or disabled, so it leaks nothing about the library.
- **Delivery:** streams through the active `StorageProvider` with
  `Content-Type` from the stored (sniffed) MIME type, `ETag` derived from the
  content checksum, `If-None-Match` → `304`, single-range requests, `HEAD`,
  `X-Content-Type-Options: nosniff`, safe disposition, and SVG served with
  the same sandboxing CSP as the authenticated routes.
- **Cache policy:** `Cache-Control: public, max-age=300,
  stale-while-revalidate=86400` — deliberately NOT the private routes'
  `immutable` policy: unpublishing must take effect at the origin
  immediately and in CDN caches within at most five minutes (stale
  content may be served while revalidating, but never for long).

### `POST /api/media/upload` — multipart upload with per-file results

- **Auth:** session + `media.write`.
- **Body:** `multipart/form-data` with repeated `file` fields and an optional
  `folderId` (empty = library root). At most `maxFilesPerUpload` files
  (default 20) per request.
- **Validation (server-side, per file):** size ≤ `maxFileSizeBytes`
  (default 10 MB), extension allow-list, and magic-byte sniffing must agree
  with the extension; text content must look like text. Duplicate filenames
  in a folder are auto-suffixed (`name-2.png`).
- **Responses:** `200 { results: [{ filename, ok: true, asset } | { filename, ok: false, error }] }`
  (request processed; individual failures are retryable),
  `400` no files / too many files / malformed multipart,
  `401` unauthenticated, `403` without `media.write`.

### `POST /api/uploads` — legacy upload adapter

- **Auth:** session + `media.write`, **or** any legacy upload permission
  (`products.create`, `products.media.manage`, `ecommerce.manage`,
  `printing.settings.manage`, `business.settings.manage`) for pre-existing
  callers. New code must use `/api/media/upload`.
- **Body:** `multipart/form-data` with a single `file` field.
- **Responses:** `200 { url, bytes }` (canonical `/media/...` URL — callers
  that stored the legacy prefix keep working because both prefixes parse to
  the same key), `400` missing/invalid file, `401`, `403`, `413` file too
  large.

### `GET /api/branding/{logo|icon}` — public configured-branding delivery

- **Auth:** none (intentionally public, narrowly scoped): the segment is a
  fixed allow-list and the only file served is the logo/icon configured in
  General settings. Managed library files are streamed from the active
  provider; previously uploaded local files still resolve; external
  configurations redirect; anything else falls back to the generated
  monogram SVG. Unknown segments answer `404`.
- **Cache:** `public, max-age=300, stale-while-revalidate=3600`.

### `POST /api/media/cron/purge` — scheduled recycle-bin auto-purge

- **Auth:** `Authorization: Bearer <MEDIA_CRON_SECRET>` (env only, ≥ 32 bytes,
  compared in constant time). No session.
- **Body:** none.
- **Behavior:** runs the same purge as the settings screen action — a no-op
  unless "Automatically purge the recycle bin" is enabled in Media settings.
  Permanently deletes only unreferenced items older than the configured
  retention; referenced items are skipped and counted.
- **Responses:** `200 { assets, folders, skippedReferenced }`,
  `401` bad/missing token, `405` non-POST, `503` secret unset/too short.

## Server actions

All actions live in `src/features/media/server/actions.ts` and run through the
standard `globalAction` guard (session + permission + Zod schema + activity
log). Inputs below are the action inputs; outputs are the `data` payload.

### Reads — `media.read`

| Action | Input | Output |
|---|---|---|
| `listMediaFolderAction` | `{ folderId?, kind?: all\|images\|documents\|media, sort?: name\|size\|date\|type, sortDir?: asc\|desc, query?, recent? }` | `{ mode: 'folder', folder, breadcrumbs, folders, assets }` or `{ mode: 'search', folders, assets }` when `query` is set. With `recent: true` (and no query) it returns the newest live assets across all folders (`listRecentMedia`, newest `updatedAt` first, limit 60) instead of a folder listing. Without `sortDir`, legacy defaults apply (name/type ascending, size/date descending) |
| `listMediaTreeAction` | `{}` | `{ folders }` (visible folder tree, trashed chains hidden) |
| `getMediaAssetAction` | `{ assetId }` | `{ asset, references: [{ label, detail, href }], folderPath }` — `href` deep-links the owning record where one exists (product, variant, and attribute-value references resolve to their product page); `null` otherwise |
| `listRecycleBinAction` | `{}` | `{ entries: [{ kind, id, name, originalPath, deletedAt, sizeBytes, referenceCount }] }` |
| `getMediaCapabilitiesAction` | `{}` | capability flags for the current user plus configured limits/base URL |

### Folders — `media.write` (create) / `media.edit` (organize)

| Action | Permission | Input | Notes |
|---|---|---|---|
| `createMediaFolderAction` | `media.write` | `{ name, parentId? }` | Zod-sanitized name; sibling conflicts refused |
| `renameMediaFolderAction` | `media.edit` | `{ folderId, name }` | Physical move first, DB path rewrite + aliases after |
| `moveMediaFolderAction` | `media.edit` | `{ folderId, parentId }` | Moving into itself/a descendant is refused |
| `copyMediaFolderAction` | `media.edit` | `{ folderId, parentId? }` | Recursive copy; copies start with zero references, name gains `(copy)` |

### Assets — `media.edit`

| Action | Input | Notes |
|---|---|---|
| `renameMediaAssetAction` | `{ assetId, filename }` | Extension may change only between equivalent formats (e.g. `.jpg` ↔ `.jpeg`); old URL redirects |
| `moveMediaAssetsAction` | `{ assetIds, folderId }` | Multi-file move with alias registration |
| `copyMediaAssetsAction` | `{ assetIds, folderId }` | Separate objects and rows; zero references initially; name clashes refused |
| `updateMediaAssetMetadataAction` | `{ assetId, altText? }` | Library-default alt text only — never touches entity-specific alt (e.g. product gallery alt) |
| `setMediaAssetVisibilityAction` | `{ assetId, visibility: 'PUBLIC' \| 'PRIVATE' }` | Publish/unpublish for IMAGES only; the authorization and rules are enforced server-side (non-images and trashed assets are refused); every change is written to the activity log |

#### Public visibility (public vs private media)

- Every asset has a `visibility` of `PRIVATE` (default) or `PUBLIC`. Private
  is the default for all uploads — nothing becomes anonymously accessible
  unless a `media.edit` holder explicitly publishes it (Media Manager details
  panel → *Public visibility*).
- Only `image/*` assets can be `PUBLIC`. A deleted (trashed or purged) asset
  is never served publicly. Library existence, product references, or
  e-commerce API credentials never change visibility — publishing is a
  separate, logged, permissioned decision made in the BMS UI.
- Renames, moves, copies and provider migrations never change a public URL:
  the public identity of an asset is its **asset ID**
  (`https://images.example.com/media/public/{assetId}`), not its storage key
  or filename. Unpublishing revokes anonymous access immediately at the
  origin (CDN caches expire within the five-minute freshness window above).

## Public media configuration

`MEDIA_PUBLIC_BASE_URL` (e.g. `https://images.example.com/media/public`)
controls BOTH public URL generation and anonymous serving; empty (the
default) disables the feature entirely. The value must be an absolute URL in
production (`https://…`), may carry a base path (`/media/public`), and must
not contain credentials, a query string, a fragment, or a wildcard host —
invalid values fail fast (deploy-time startup error), never a silent
fallback to the BMS domain. The variable is independent of the media
settings' `baseMediaUrl` (which continues to control authenticated preview
URLs and must stay untouched).

Consumers (storefronts, integrations, feeds) receive already-resolved public
URLs from the public ecommerce API — the primary image, gallery, per-variant
image, social image, and `<img>` sources inside the rich description/short
description HTML are all rewritten by the media resolver for assets that are
publishable. Managed images that are private/unresolved are emitted as null
(or dropped from the gallery, order preserved) — an authenticated BMS URL is
never exposed publicly. External `https://` image URLs pass through
unchanged.

### Recycle bin — `media.delete` / `media.restore` / `media.permanent_delete`

| Action | Permission | Input | Rules |
|---|---|---|---|
| `trashMediaAssetsAction` / `trashMediaFoldersAction` | `media.delete` | `{ assetIds }` / `{ folderIds }` | Soft-delete only. Refused with `MEDIA_REFERENCED` while any `MediaReference` exists (folder trash checks the whole subtree) |
| `restoreMediaAction` | `media.restore` | `{ assetIds, folderIds }` | Restores the file/folder and its structure to the original location |
| `permanentDeleteMediaAssetsAction` / `permanentDeleteMediaFoldersAction` | `media.permanent_delete` | `{ assetIds }` / `{ folderIds }` | Only from the bin; referenced files refused again server-side; physical object removed |
| `emptyRecycleBinAction` | `media.permanent_delete` | `{}` | Returns `{ deleted, skipped }`; referenced items are kept and reported |
| `purgeRecycleBinAction` | `media.permanent_delete` | `{}` | Retention-based purge (same rules as the cron route); manual runs ignore the auto-purge toggle |

### Import and maintenance

| Action | Permission | Input | Notes |
|---|---|---|---|
| `importMediaFromUrlAction` | `media.write` | `{ url, folderId? }` | SSRF-guarded fetch into the library (see architecture doc); already-managed URLs return the existing asset |
| `registerMediaFilesAction` | `media.write` | `{}` | Backfills registry rows for pre-existing files without moving them, then rebuilds references |
| `rebuildMediaReferencesAction` | `media.settings.manage` | `{}` | Recomputes every `MediaReference` from current entity values |

### Settings and provider migration — `media.settings.manage`

| Action | Input | Notes |
|---|---|---|
| `saveMediaSettingsAction` | full media settings object (Zod-validated) | Provider switch is refused while live files remain on the old provider (`MEDIA_PROVIDER_MIGRATION_REQUIRED`) — use migrate instead |
| `verifyMediaStorageAction` | `{ kind: LOCAL\|S3 }` | Reachability probe for the chosen provider |
| `migrateMediaProviderAction` | `{ target: LOCAL\|S3 }` | Copies + verifies (size/checksum) every object, then flips catalogue rows and the active-provider setting; canonical URLs do not change |

## Common errors

| Code / message | Meaning |
|---|---|
| `MEDIA_REFERENCED` | Trash/permanent-delete refused because application records still reference the file; the detail view lists them |
| `MEDIA_NOT_TRASHED` | Permanent delete attempted on a live (non-trashed) item |
| `MEDIA_PROVIDER_MIGRATION_REQUIRED` | Settings tried to switch provider directly; run the verified migration |
| validation errors | Invalid names/keys, disallowed extension/MIME, file too large, folder move into itself/descendant, sibling name conflicts |
