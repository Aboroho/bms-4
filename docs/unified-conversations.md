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
security, `orderid:` convention, identity linking, inbox links).

## The experiences

- **Global inbox — `/communications`** (People → Conversations): desktop shows
  three panels — conversation list (search + store/platform/account/unread
  filters), the active chat, and a customer/order context panel. On phones it
  is a dedicated full-screen master–detail view: the list fills the screen,
  selecting a conversation slides the chat in horizontally (a lightweight CSS
  transition that honours `prefers-reduced-motion`), and back slides it out.
- **Contextual chat — `/communications/c/<conversationId>?from=…`**: opened
  from the Communication history cards on customer and order pages ("Open
  chat" per conversation). It shows ONLY the selected conversation with a clear
  back action to the originating page (`from` is validated as an internal
  path). Customers with several conversations get the list in the history card
  as the selector. Contextual access reuses the same components, permissions
  and send pipeline — it never creates duplicate conversation records.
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
| WhatsApp | `POST /{phone-number-id}/messages` (Cloud API) | WhatsApp access token, wa_id recipient; text + approved templates only |

Rules enforced server-side on every send:

- **Idempotency** — the client generates a request id per send; retrying (or
  double-clicking) can never create a duplicate message.
- **Lifecycle** — messages move PENDING → SENDING → SENT → DELIVERED → READ,
  or FAILED with the platform's understandable reason shown inline in the
  chat. Only statuses a platform actually reports are ever set for it.
- **Echo reconciliation** — a message is stored (provisional id, SENDING)
  BEFORE the platform call. If the Messenger/Instagram webhook echo arrives
  before or after the send API response, it is merged into the same row —
  duplicates are created in neither order.
- **Messaging windows** — Messenger and Instagram only allow replies within
  24 hours of the customer's last message (no bypass tags are offered, ever);
  WhatsApp's 24-hour customer service window applies, and outside it only an
  APPROVED TEMPLATE may be sent (template name + language form in the
  composer). Blocked sends show the exact reason; the client can never
  override any of this.
- **Failures** — platform errors (expired token, missing permission, outside
  window) are stored on the message and rendered understandably, with retry.

## Live updates (polling)

- The open chat polls `/api/communications/conversations/<id>/messages?since=…`
  every **5 seconds** while the tab is visible — an incremental cursor
  (`updatedAt`) means only new or changed rows travel. Hidden tab or closed
  chat → polling stops; returning to the tab refreshes immediately. Requests
  never overlap, stale responses are discarded, errors back the interval off
  (5s → … capped 60s). All of this is database-backed — Meta APIs are never
  polled.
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
`whatsapp_business_messaging`. The token is verified against the Cloud API
before being stored encrypted with the shared credential utility, the app
subscribes itself to the WABA webhooks best-effort, and the number appears as a
connected account (same one-store-per-number rule as Pages). An Embedded
Signup flow can replace this manual form later without data changes.

WhatsApp webhook delivery additionally requires, in the Meta Developer
Dashboard: the same callback URL + verify token configured on the app's
**WhatsApp product**, subscribed to the `messages` field for the WABA.

### Webhook subscription distinctions (all three platforms)

- **Messenger**: app-level webhook callback + verify token, and the Page
  subscription to `messages, message_echoes, message_deliveries, message_reads`
  (connecting a Page subscribes it via `subscribed_apps` best-effort).
- **Instagram**: the Instagram messaging webhook fields must be configured
  through the **Instagram webhook product/object** in the App Dashboard —
  Page `subscribed_apps` alone does NOT enable Instagram messaging webhooks.
- **WhatsApp**: the **WhatsApp product** webhook configuration plus the
  WABA-side subscription (also created best-effort at connect time).

The single endpoint `/api/webhooks/meta/messaging` normalizes all three
objects (`page`, `instagram`, `whatsapp_business_account`) including incoming
messages, outgoing echoes (Messenger/Instagram), delivery receipts, read
receipts/watermarks and WhatsApp sent/delivered/read/failed statuses.

## Data model additions (communication tables only)

Baseline schema additions (in `20261226120000_init`):

- `CommunicationAccount`: `wabaId`, `phoneNumberId` (WhatsApp identifiers; the
  encrypted token reuses the existing column).
- `CommunicationConversation`: `lastInboundAt` (messaging windows),
  `syncCursor`/`syncedAt` (history pagination).
- `CommunicationMessage`: `status` (enum
  RECEIVED/PENDING/SENDING/SENT/DELIVERED/READ/FAILED), `requestId`
  (idempotency, unique per conversation), `sentByUserId`/`sentByName`,
  `failureCode`/`failureMessage`, `deliveredAt`/`readAt`, `updatedAt`
  (polling change cursor).
- New `CommunicationReadState` — per-user, per-conversation read cursor;
  unread counts are computed from it.

No columns were added to Store, Customer or Order.

## Permissions

| Key | Scope | Purpose |
| --- | --- | --- |
| `communications.history.view` | assigned stores | Read conversations, use the inbox and chat, mark read. |
| `communications.send` | account's store (resource) | Reply from the composer — checked SEPARATELY from viewing; viewers without it get a readable reason instead of the composer. |
| `communications.identity.manage` | account's store | Link/unlink identities (unchanged). |
| `meta.settings.*` | active store | Connect/manage accounts incl. WhatsApp numbers (unchanged). |

The Conversations navigation entry appears with `communications.history.view`.

## Graph API version

The default Graph API version is now **v27.0**, centralized in
`metaGraphApiVersion()` (`META_GRAPH_API_VERSION` still overrides). Upgrading
again is a one-line configuration change.

## Known limitations (honest)

- Nothing in this integration has been verified against live Meta accounts in
  this codebase's test suite — every Meta call in tests is mocked. Real
  sending requires the app to hold the messaging permissions (App Review /
  Business Verification for real customers) and correctly configured
  webhooks.
- WhatsApp history before connection is unavailable by API design; WhatsApp
  media is stored as metadata only (authenticated download not implemented);
  WhatsApp template MANAGEMENT (creating/approving templates) happens in the
  Meta Business dashboard — the app only sends approved ones by name.
- Instagram sending always goes through the linked Facebook Page (Facebook
  Login path). The separate Instagram Login API is deliberately not used.
- Historical sync imports are conservative: `orderid:` references found in
  old history are flagged and hidden but do not re-run order matching.
- The inbox's unread-only filter evaluates the most recent 120 conversations
  per query.
