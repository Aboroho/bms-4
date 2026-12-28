# Unified conversations (Messenger, Instagram, WhatsApp)

A complete in-app messaging experience built on the existing Meta messaging
integration: a global conversations inbox, contextual chat from customer and
order detail pages, real message sending through each platform's official API,
delivery/read statuses, per-user unread state and database-backed live
polling. Incoming messages still arrive exclusively through the existing
webhook — there is no separate messaging server, no queue, no Redis and no
Socket.IO; everything lives in the existing Next.js application and
PostgreSQL database.

The earlier integration documentation still applies — read
`docs/meta-messaging.md` first (app creation, env vars, OAuth, webhook
security, `ordercode:` convention, identity linking, inbox links).

## The experiences

- **Global inbox — `/communications`** (People → Conversations): desktop shows
  three panels — conversation list (search + store/platform/account/unread
  filters), the active chat, and a customer/order context panel. On phones,
  opening a conversation mounts a genuine full-screen chat surface
  (`MobileChatShell`): a fixed layer above ALL dashboard chrome (Topbar,
  mobile bottom navigation, page card/padding) that fills the visual
  viewport, locks background scroll, and respects safe-area insets. The
  conversation list underneath keeps its DOM, scroll position and filters
  untouched, so Back returns to the preserved list state. Selection pushes a
  history entry, so the mobile browser Back button also closes the chat.
- **Contextual chat — `/communications/c/<conversationId>?from=…`**: opened
  from the Communication history cards on customer and order pages ("Open
  chat" per conversation). It shows ONLY the selected conversation with a clear
  back action to the originating page (`from` is validated as an internal
  path). On phones it uses the same full-screen shell as the inbox; on
  desktop it keeps the dashboard card with the context panel on the right.
  Customers with several conversations get the list in the history card
  as the selector. Contextual access reuses the same components, permissions
  and send pipeline — it never creates duplicate conversation records.
- **One header per layout**: the chat renders exactly one compact header
  (back on mobile/contextual, initials avatar, customer name, platform
  indicator, connected account/store line, compact actions). Customer/order
  details live in the context panel (desktop) or a bottom context sheet
  behind the header info button (mobile) — never as permanent chrome.
- **Keyboard behaviour**: a lightweight `useVisualViewport` hook tracks
  `window.visualViewport` (resize/scroll) and writes `--chat-vv-height` /
  `--chat-vv-top` CSS variables on the shell, coalesced through
  `requestAnimationFrame` and without React state, so the composer rides
  the visible bottom edge as the Android/iOS keyboard opens and closes
  while the header stays put and the message list scrolls independently.
  (`100dvh` remains the fallback where the API is unavailable.)
- The existing "Open in Meta Inbox" link remains as an optional EXTERNAL
  action next to the in-app chat; nothing about the in-app chat fabricates
  Business Suite deep links.

## Sending

The composer sends through isolated platform adapters
(`src/features/communications/infrastructure/messaging/adapters.ts`):

| Platform | API | Token / identifiers |
| --- | --- | --- |
| Messenger | `POST /{page-id}/messages` (Page Send API) | Page access token, PSID recipient |
| Instagram | `POST /{linked-page-id}/messages` (Facebook Login path) | Page access token, IGSID recipient — never the separate Instagram Login API |
| WhatsApp | `POST /{phone-number-id}/messages` (Cloud API) | WhatsApp access token, wa_id recipient; text, approved templates, and media (upload to `/{phone-number-id}/media` first) |

Rules enforced server-side on every send:

- **Idempotency** — the client generates a request id per send *attempt*;
  resubmitting the same attempt (double-click, client retry) returns the
  existing row and never sends twice.
- **Retries are explicit and safe** — retrying a FAILED message through the
  chat's **Retry** action distinguishes three cases: a *definitive* refusal
  (Meta answered with an error) creates a **new attempt** with a fresh
  idempotency key, linked to the failed one (`retriedFromMessageId`),
  resending the original text or the **structured WhatsApp template**
  (name/language retained on the row — never downgraded to plain text); an
  *ambiguous* outcome (`failureCode = OUTCOME_UNKNOWN`: transport failure or
  no message ID came back) is **reconciled first** — the server looks for the
  delivered echo and adopts it if found, and only an explicit staff
  confirmation ("The customer did not receive it — send again") allows a new
  attempt. Ambiguous outcomes are never blindly resent.
- **Lifecycle** — messages move PENDING → SENDING → SENT → DELIVERED → READ,
  or FAILED with the platform's understandable reason shown inline in the
  chat. Only statuses a platform actually reports are ever set for it.
- **Echo reconciliation** — a message is stored (provisional id, SENDING)
  BEFORE the platform call. If the Messenger/Instagram webhook echo arrives
  before or after the send API response, it is merged into the same row —
  duplicates are created in neither order.
- **Messaging windows are the platform's call** — BMS deliberately does NOT
  pre-judge the 24-hour Messenger/Instagram reply window or WhatsApp's
  customer-service window (`lastInboundAt` is kept for display only). Free
  text and attachments are always attempted against the platform API whenever
  the account is connected and the user may send; if Meta refuses (e.g. an
  expired window), the refusal is stored on the FAILED message with a
  normalized reason. WhatsApp templates remain an explicit composer choice
  ("Send as template") and are never forced or auto-substituted.
- **Failures** — platform errors (expired token, missing permission, outside
  window) are stored on the message (structured `failureCode` +
  understandable `failureMessage`) and rendered understandably in the chat,
  with the retry affordance described above. A webhook failure alone never
  blocks sending — only credential/connection state does.
- **Reply-to-message** — staff can reply to a specific message from the chat
  (Reply action on the bubble; preview bar above the composer). The client
  sends only the original message's BMS id; the server re-resolves it in the
  same conversation, requires a real provider id (provisional `pending:`
  rows are rejected), and stores a snapshot (sender label, preview text,
  message type, provider id) so the quote survives deletion of the original
  (FK is `ON DELETE SET NULL`). Native payloads: Messenger/Instagram use
  top-level `reply_to: {mid}`; WhatsApp uses `context: {message_id}` (never
  on templates — Meta shows no quote bubble for template replies). Customer
  native replies are captured the same way from webhooks
  (`message.reply_to.mid` / WhatsApp `context.id`) and resolved to the stored
  original. Multiple attachments in one send quote only on the first unit.

## Linking a conversation to an order (`ordercode:`)

To associate a chat with an order, staff send a message that **begins** with
`ordercode:` followed by the **human-readable order code shown in BMS**
(e.g. `ordercode:ORD-000123`) — from Meta Business Suite or from the in-app
composer. Rules:

- The reference must be at the **beginning** of the outgoing message
  (leading whitespace is ignored); a reference in the middle of a sentence
  is just ordinary text. Anything after the code may be normal message text
  and is delivered to the customer.
- Use the code displayed on the order in BMS — **never copy the internal
  database ID**; matching resolves order codes only and never looks orders
  up by database ID. The legacy `orderid:` prefix is still recognised for
  flagging old reference messages, but its token is resolved as an order
  code too.
- Matching is restricted to the **connected account's store**: an order code
  belonging to another store never matches (and reveals nothing). Matching
  is an exact, case-insensitive code match — no partial or approximate
  matching, and no matching by customer name/phone/username.
- A successful match links the message (and, if unset, the conversation) to
  the order and links the chat identity to the order's customer — unless the
  identity is already linked to a different customer, in which case the
  existing link is kept and the conflict is recorded. Reference messages are
  stored but hidden from normal chat/history display.
- Empty/malformed references, nonexistent codes, foreign-store codes and
  ambiguous codes create **no order association** (the message is still
  stored as a hidden system reference). Webhook-echo matching is
  Messenger/Instagram only (WhatsApp delivers no outgoing echoes).

## Attachments (images, video, audio, files)

Chat attachments are real pixels/files end-to-end — inbound, outbound,
stored, retried — across all three platforms, using the same lifecycle as
text (no parallel messaging system, no new server, no Socket.IO):

- **Rendering**: images render inline (lazy-loaded, natural aspect, tap to
  open a lightbox with save); video/audio use native controls with
  metadata-only preload (opening a chat never downloads every binary);
  PDFs get Open + Save actions; other files get a card with name, type and
  size. Multiple attachments share one bubble with the text, timestamp,
  sender label and delivery/failure state. Unavailable bytes degrade to a
  clear "Attachment unavailable" state — never a broken image.
- **Dedicated upload flow** (`POST /api/communications/conversations/<id>/attachments`):
  deliberately NOT the generic `/api/uploads` endpoint. The conversation
  and its account/store are resolved server-side (`communications.send` in
  the account's own store; a client-supplied store id is never read), the
  real content type is sniffed from magic bytes (the browser-declared MIME
  is ignored; executables, markup/scripts and unrecognised content are
  rejected), platform format/size limits apply, and the file is staged
  under `UPLOAD_DIR/communications/staging/` with a manifest binding it to
  the uploading user + conversation + store. Staged copies are pruned after
  an hour when new uploads arrive. The send command re-checks the binding
  and re-validates before dispatch, so handles cannot be replayed across
  conversations, users or stores.
- **Outbound fan-out**: providers send exactly one attachment per message,
  so each attachment is its own lifecycle unit (provisional row → platform
  upload/send → SENT/FAILED) under a derived request id
  (`<requestId>#<index>`) — resubmitting the same attempt returns the units
  that already exist and never duplicates one. The staged file is promoted
  to durable storage and its `CommunicationAttachment` row persisted BEFORE
  the platform call, so a definitive failure keeps the stored original for
  a safe retry (retry re-uploads the stored file, never a metadata-only
  row) and an ambiguous failure keeps exactly what may have been sent.
  Captions: WhatsApp captions ride on the first caption-capable media
  (image/video/document, with the filename on documents); on
  Messenger/Instagram the caption is sent as its own text message first.
  Templates cannot carry attachments. Like free text, attachment units are
  always attempted — the platform's own acceptance/refusal decides.
- **Outbound per platform** (central Graph version, tokens server-side):
  Messenger and Instagram upload via `POST /{page-id}/message_attachments`
  (reusable attachment, then send by `attachment_id`) — Instagram always
  through its LINKED PAGE, never the Instagram Login API. WhatsApp uploads
  to `POST /{phone-number-id}/media`, then sends one media message
  referencing the uploaded media id (caption/filename where supported).
  The provider attachment/media id is stored on the row
  (`externalAttachmentId`).
- **Limits**: a BMS operational cap of 25MB per file applies to staging and
  outbound sends (and at most 10 attachments per message). Platform caps
  tighten it per kind — WhatsApp: image (JPEG/PNG) 5MB, video 16MB, audio
  16MB, document 25MB (BMS cap under Meta's 100MB), sticker (WEBP) 500KB.
  Messenger/Instagram: 25MB across image/audio/video/file, with
  platform-specific type allowlists (e.g. GIF images on Messenger only).
  The exact rules live in `domain/attachment-policy.ts` (pure, shared by
  picker accept list, staging, send validation and inbound checks).
- **Inbound persistence & hydration**: the webhook stores attachment
  metadata in the message transaction (no network I/O inside it). After
  commit, binaries are downloaded best-effort in the background, and the
  protected media endpoint lazily hydrates anything still missing on first
  view — so pre-existing media-id-only rows recover automatically.
  WhatsApp: the media id is resolved with the conversation account's own
  decrypted token (`GET /{media-id}` → temporary URL → authorised binary
  download); Messenger/Instagram: the signed CDN URL is fetched from
  trusted Meta hosts only (`.fbcdn.net`, `.facebook.com`, `.fbsbx.com`,
  `.cdninstagram.com`, `.instagram.com`) and no token is sent to the CDN.
  Downloads are bounded (30s timeout, 3 attempts, 100MB hard streaming
  cap) and the sniffed content is validated before persisting. Temporary
  Meta URLs and tokens never reach the browser.
- **Durable storage & protected serving**: binaries live under
  `UPLOAD_DIR/communications/messages/<messageId>/<uuid>.<ext>` (same
  `bms_uploads` volume in Docker). Rows carry a relative `storageKey`
  (migration `20261228120000_communication_attachment_storage_key`); no
  absolute paths appear in browser payloads. Clients only ever receive
  `/api/communications/attachments/<attachmentId>`, which checks
  `communications.history.view` in the account's store, resolves the key
  traversal-safely, and streams the bytes with the correct content type,
  safe disposition, `Cache-Control: private, no-store` and `nosniff`.
  Chat queries map every attachment URL to this endpoint, never to a
  stored temporary Meta URL.

## Live updates (polling)

- The open chat polls `/api/communications/conversations/<id>/messages?since=…`
  every **5 seconds** while the tab is visible — an incremental cursor
  (`updatedAt`) means only new or changed rows travel. Hidden tab or closed
  chat → polling stops; returning to the tab refreshes immediately. Requests
  never overlap, stale responses are discarded, errors back the interval off
  (5s → … capped 60s). All of this is database-backed — Meta APIs are never
  polled. On mobile the chat panel mounts only while the full-screen pane is
  open, so returning to the list stops its polling entirely.
- The inbox list refreshes every ~45 seconds and after relevant actions
  (sends, reads), also database-backed and paginated.

## History synchronization

"Sync history" in the chat header (and "Load older messages") pull one page of
conversation history through the official Conversation messages API
(`GET /{conversation-id}/messages`), deduplicated by message id, with the
paging cursor stored for further "older" pages. **Meta does not guarantee full
message access** — the UI states this honestly. The WhatsApp Cloud API has NO
message-history endpoint; the chat explains that only messages received since
the number was connected exist.

## WhatsApp Cloud API connection

On `/settings/meta` (per store): enter the **WhatsApp Business Account ID**,
the **phone number ID** and a **system-user access token** with
`whatsapp_business_messaging` (plus `whatsapp_business_management` so BMS can
list the WABA's numbers). Before anything is stored, BMS verifies the token
against the phone-number API, **lists the WABA's phone numbers**
(`GET /{waba-id}/phone_numbers`) and requires the supplied phone number ID to
be among them — a number that does not belong to the WABA is refused, never
saved. The app then subscribes to the WABA webhooks and **verifies by reading
back `/{waba-id}/subscribed_apps`**; credential validity and webhook health
are stored as separate axes (the settings UI says which one is incomplete).
The number appears as a connected account (same one-store-per-number rule as
Pages). An Embedded Signup flow can replace this manual form later without
data changes.

WhatsApp webhook delivery additionally requires, in the Meta Developer
Dashboard: the same callback URL + verify token configured on the app's
**WhatsApp product**, subscribed to the `messages` field for the WABA.

### Webhook subscription distinctions (all three platforms)

- **Messenger**: app-level webhook callback + verify token, and the Page
  subscription to `messages, message_echoes, message_deliveries, message_reads`
  (connecting a Page subscribes it via `subscribed_apps` and verifies by
  read-back; a failed verification is shown as webhook-incomplete with a
  one-click retry — sending is not blocked by it).
- **Instagram**: the Instagram messaging webhook fields must be configured
  through the **Instagram webhook product/object** in the App Dashboard —
  Page `subscribed_apps` alone does NOT enable Instagram messaging webhooks.
- **WhatsApp**: the **WhatsApp product** webhook configuration plus the
  WABA-side subscription (created at connect time and verified by read-back).

The single endpoint `/api/webhooks/meta/messaging` normalizes all three
objects (`page`, `instagram`, `whatsapp_business_account`) including incoming
messages, outgoing echoes (Messenger/Instagram), delivery receipts, read
receipts/watermarks and WhatsApp sent/delivered/read/failed statuses.

## Data model additions (communication tables only)

Baseline schema additions (in `20261001000000_first_production_baseline`):

- `CommunicationAccount`: `wabaId`, `phoneNumberId` (WhatsApp identifiers; the
  encrypted token reuses the existing column).
- `CommunicationConversation`: `lastInboundAt` (last customer message;
  informational only — sends are never gated on it),
  `syncCursor`/`syncedAt` (history pagination).
- `CommunicationMessage`: `status` (enum
  RECEIVED/PENDING/SENDING/SENT/DELIVERED/READ/FAILED), `requestId`
  (idempotency, unique per conversation), `sentByUserId`/`sentByName`,
  `failureCode`/`failureMessage`, `deliveredAt`/`readAt`, `updatedAt`
  (polling change cursor).
- New `CommunicationReadState` — per-user, per-conversation read cursor;
  unread counts are computed from it.
- Later migration (`20261227120000_meta_webhook_health_retry_pending_status`):
  `CommunicationAccount.webhookStatus`/`webhookLastError`/`webhookVerifiedAt`
  (webhook health tracked separately from credential health);
  `CommunicationMessage.templateName`/`templateLanguageCode` (structured
  WhatsApp template identity for faithful retries) and
  `retriedFromMessageId` (retry-attempt lineage); new
  `CommunicationPendingStatus` table parking delivery/read/failed receipts
  that arrive before the platform message ID is known.
- Attachment migration (`20261228120000_communication_attachment_storage_key`):
  nullable `CommunicationAttachment.storageKey` — the durable relative
  storage reference under `UPLOAD_DIR`. Null means the binary has not been
  persisted yet (the media endpoint hydrates it lazily from the platform
  reference). Existing rows are unaffected.
- Profile-lookup/removal migration
  (`20261229120000_messenger_profile_lookup_and_account_removal`), additive
  only: `CommunicationIdentity.profileLookupStatus` (enum
  NOT_ATTEMPTED/IN_PROGRESS/SUCCEEDED/FAILED) with
  `profileLookupAttemptedAt`/`profileLookupError` for the one-time automatic
  Messenger name lookup (see `docs/meta-messaging.md` "Messenger customer
  names"), and nullable `CommunicationAccount.removedAt` — the settings
  archive marker set by "Remove from settings". Removal never deletes the
  account row or its captured history; reconnecting clears the marker.
- Reply migration (`20261230090000_message_reply_relationship`), additive
  only: nullable `CommunicationMessage.replyToMessageId` (self-FK,
  `ON DELETE SET NULL` — deleting an original never deletes its replies)
  plus snapshot columns `replyToExternalId`, `replyToSenderName`,
  `replyToPreviewText`, `replyToMessageType`. All nullable; existing rows
  are unaffected. The snapshot is always derived server-side from the stored
  original (or the webhook's native reply reference), never from the client.

No columns were added to Store, Customer or Order.

## Permissions

| Key | Scope | Purpose |
| --- | --- | --- |
| `communications.history.view` | assigned stores | Read conversations, use the inbox and chat, mark read, stream attachment binaries from `/api/communications/attachments/<id>` (store resolved from the attachment's own conversation/account, never from client input), and run the desktop Messenger "Retry name lookup" action (account store enforced server-side). |
| `communications.send` | account's store (resource) | Reply from the composer and stage chat attachments — checked SEPARATELY from viewing; viewers without it get a readable reason instead of the composer. |
| `communications.identity.manage` | account's store | Link/unlink identities (unchanged). |
| `meta.settings.*` | active store | Connect/manage accounts incl. WhatsApp numbers (unchanged). |

The Conversations navigation entry appears with `communications.history.view`.

## Graph API version

The default Graph API version is **v27.0**, centralized in
`src/lib/meta-graph-version.ts` (`metaGraphApiVersion()`; the
`META_GRAPH_API_VERSION` env var is the sole override). Messaging and the
ecommerce Conversions API share this one module — a regression test scans the
sources to keep hardcoded `vXX.Y` literals out. Upgrade procedure: verify
endpoint support in Meta's changelog, set the env var, restart, run tests,
watch health/delivery. See `docs/meta-messaging.md`.

## Known limitations (honest)

- Nothing in this integration has been verified against live Meta accounts in
  this codebase's test suite — every Meta call in tests is mocked. Real
  sending requires the app to hold the messaging permissions (App Review /
  Business Verification for real customers) and correctly configured
  webhooks.
- WhatsApp history before connection is unavailable by API design; WhatsApp
  template MANAGEMENT (creating/approving templates) happens in the Meta
  Business dashboard — the app only sends approved ones by name.
- Inbound media hydration is lazy by design: a just-received attachment may
  show as temporarily unavailable until its first background/lazy download
  completes (WhatsApp media ids stay resolvable for days, so the recovery
  path remains available). Inbound downloads are capped at 100MB; outbound
  staging/sends are capped at the 25MB BMS operational limit.
- Mobile keyboard behaviour is verified in emulated Chromium (visual
  viewport resize simulation); a physical Android/iOS device check is still
  recommended before relying on it in production.
- Native reply quotes follow platform rules: WhatsApp does not show a quote
  bubble on template replies, and hides the quote when the original message
  was deleted or moved to long-term storage (~30 days). BMS always keeps its
  own stored quote snapshot regardless.
- Instagram sending always goes through the linked Facebook Page (Facebook
  Login path). The separate Instagram Login API is deliberately not used.
- Messenger customer names are best-effort and one-time: without the app's
  Business Asset User Profile Access approval (or when a customer made no
  name public) the conversation shows "Unknown profile"; staff may retry the
  lookup manually from the desktop context panel. Pre-existing nameless
  conversations are never auto-fetched.
- Historical sync imports are conservative: `ordercode:` references found in
  old history are flagged and hidden but do not re-run order matching.
- The inbox's unread-only filter evaluates the most recent 120 conversations
  per query.
