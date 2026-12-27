# Meta messaging integration (Facebook Messenger & Instagram)

A lightweight, store-scoped integration that captures Messenger and Instagram
conversation history into BMS for staff convenience and customer/order
communication records.

> **Update:** the unified conversations release added an in-app inbox, chat
> and composer on top of this integration — staff can now read AND reply from
> inside BMS (plus WhatsApp Cloud API support). See
> **`docs/unified-conversations.md`** for the chat experience, sending rules,
> WhatsApp connection and webhook subscription details. This document covers
> the foundation: app setup, OAuth, webhook security, `ordercode:` matching and
> identity linking.

There is still no queue, no Redis and no media storage — sending goes through
each platform's official API synchronously, and attachments remain metadata
only.

## Architecture

Everything lives in `src/features/communications/` following the repository's
feature layout (`domain` / `application` / `infrastructure` / `server` /
`schemas` / `ui`). One centrally owned Meta Developer App is shared by all
stores; each store connects its own Pages/Instagram accounts.

- Webhook endpoint: **`/api/webhooks/meta/messaging`** (GET verification, POST reception).
- Settings page: **`/settings/meta`** (Administration → Meta Messaging), store-scoped to the active store.
- OAuth routes: `/api/meta/oauth/start` and `/api/meta/oauth/callback`.

Data lives in dedicated tables only (`CommunicationAccount`,
`CommunicationIdentity`, `CommunicationConversation`, `CommunicationMessage`,
`CommunicationAttachment`); existing tables gained no columns — `Store`,
`Customer` and `Order` only carry Prisma inverse relation fields.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `META_APP_ID` | App ID of the centrally owned Meta Developer App. |
| `META_APP_SECRET` | App Secret. Used for OAuth code exchange and webhook signature validation. **Never exposed to the browser.** |
| `META_WEBHOOK_VERIFY_TOKEN` | The verify token you also enter in the Meta Developer Dashboard; the GET handshake compares it timing-safely. |
| `META_OAUTH_REDIRECT_URI` | Optional. Defaults to `<public base URL>/api/meta/oauth/callback`. |
| `META_GRAPH_API_VERSION` | Optional Graph API version override (default `v27.0`). This is the **sole** override for every Meta Graph API call in BMS — messaging and the ecommerce Conversions API both resolve the version through `src/lib/meta-graph-version.ts`. Never hardcode a `vXX.Y` literal in a caller. |
| `PUBLIC_BASE_URL` | The deployment's canonical public HTTPS address — the webhook callback URL shown in settings is built from it, **never** from the incoming Host header. Falls back to `BETTER_AUTH_URL`. |

**Graph version upgrade procedure:** (1) confirm in Meta's official changelog
that every endpoint BMS calls supports the target version; (2) set
`META_GRAPH_API_VERSION` and restart; (3) run the test suite; (4) watch the
Meta settings page (credential + webhook health) and ecommerce delivery logs.
Meta removes old versions on its own schedule (v20.0 was removed in September
2026), so a stale pin silently breaks API calls — which is why the version
lives in exactly one module.

Access tokens are encrypted with the existing credential encryption utility
(`src/lib/courier-credentials.ts`, AES-256-GCM under
`COURIER_CREDENTIALS_ENCRYPTION_KEY`) before persistence and never leave the
server — the UI only ever shows a masked marker of whether credentials exist.
**Encryption readiness is a hard prerequisite:** when the key is missing or
invalid, the settings page says so explicitly and OAuth start, Page connect
and WhatsApp connect all refuse to run — a token that cannot be stored safely
must never look "connected". (Rotating the key requires re-encrypting stored
ciphertext; ecommerce credentials use their own separate key and are
unaffected.)

## Meta Developer Dashboard setup

1. Create a **Business**-type app at <https://developers.facebook.com/apps/>
   and add the **Messenger** and **Instagram** products.
2. Under **Facebook Login → Settings**, add the deployment's
   `…/api/meta/oauth/callback` as a valid OAuth redirect URI.
3. Under **Webhooks**, choose the callback URL shown on `/settings/meta` and
   enter the same verify token as `META_WEBHOOK_VERIFY_TOKEN`. Meta performs a
   GET handshake (`hub.mode`, `hub.verify_token`, `hub.challenge`); the settings
   page shows when it last succeeded.
4. Subscribe the **Page** object to **`messages`**, **`message_echoes`**,
   **`message_deliveries`** and **`message_reads`** — incoming customer
   messages, echoes of messages staff send from the Page, and the
   delivery/read receipts the inbox uses for message statuses. BMS subscribes
   the Page to exactly these fields at connect time (Page-level
   `subscribed_apps`) and **verifies by read-back**; the app-level webhook
   fields above must still include them for delivery to occur.
5. For Instagram messaging, the Instagram Professional account must be linked
   to its Facebook Page and the Instagram messaging webhooks enabled for the app
   (the linked Page subscription plus the Instagram messaging webhook fields —
   see Meta's Instagram messaging documentation for the current fields).

## Required permissions and App Review

Requested at OAuth start: `pages_show_list`, `pages_manage_metadata`,
`pages_read_engagement`, `pages_messaging`, `instagram_basic`,
`instagram_manage_messages`, `business_management`.

**OAuth succeeding does not mean these permissions are granted.** For users
beyond people with a role on the app (admins/developers/test users), Meta
requires **App Review** of the messaging permissions and usually **Business
Verification** before webhooks deliver real customer messages. BMS records
credential health and webhook health as **separate axes** per account
(`connectionStatus`/`tokenStatus` vs `webhookStatus`): a valid token with a
failed subscription shows as "Webhook subscription incomplete" (sending still
works; inbound may not arrive), an invalid token shows as "Credentials
invalid". A credential test never clears an unresolved webhook failure, and
the settings page offers a dedicated **Retry webhook subscription** action.

## Connecting accounts (multiple stores, multiple Pages)

1. A user with `meta.settings.manage` **in the store** opens `/settings/meta`
   and presses **Connect account** (the active store is the target; the start
   route re-checks the permission server-side).
2. Meta authorization runs with a signed, CSRF-protected `state` bound to the
   user + store.
3. The callback exchanges the code server-side and seals the short-lived user
   token into an encrypted httpOnly cookie (it never reaches browser JS).
4. Back on `/settings/meta`, the user selects which Pages (and their linked
   Instagram accounts) to connect. Page access tokens are fetched server-side;
   the **Page access token** is used for Page and linked-Instagram messaging —
   user and Page tokens are never treated as interchangeable.
5. Tokens are encrypted and stored with status metadata; the app subscribes
   the Page to the webhook fields and **verifies the subscription by reading
   back `/{page-id}/subscribed_apps`**. The account becomes CONNECTED on
   credential validity alone — webhook outcome is recorded only in the
   webhook-health fields, so a subscription failure never masquerades as a
   credential failure (or vice versa).

One store may connect **many Pages/Instagram accounts**. The same platform
account can be connected to **exactly one store** (database unique constraint on
`platform + externalAccountId`). Moving an asset between stores follows an
explicit, safe policy: another store may take an account over **only** after it
was disconnected there **and** it has no captured conversation history —
captured history never moves between stores, so an account with history stays
with its original store permanently. Every other attempt is refused with a
clear conflict, never a silent move. Instagram Professional accounts are
always connected through their linked Facebook Page.

Account actions: **Test connection** (verifies the stored credential only,
with platform-appropriate Graph fields — Page `id,name`; Instagram
`id,username,name`; WhatsApp phone-number fields — and never resurrects a
disconnected account or clears webhook failures), **Retry webhook
subscription** (re-subscribes and re-verifies only the webhook setup),
**Reconnect** (fresh OAuth for the same store), **Disconnect** (erases the
token, keeps captured history), and per-account **Meta Business ID** editing.

## Webhook processing

`POST /api/webhooks/meta/messaging`:

- Reads the **raw body bytes** and validates `X-Hub-Signature-256`
  (HMAC-SHA256 with the App Secret, timing-safe) before parsing anything.
  Invalid signatures are rejected with 401; nothing credential-like is logged.
- Normalizes `object: "page"` (Messenger) and `object: "instagram"` payloads
  into one internal message shape. Deliveries and reads update message
  statuses; unsupported events (reactions, deletions) are ignored safely.
- Resolves the connected account by the **Page/Instagram account ID in the
  payload** — a store ID claimed by a payload is never trusted.
- Processes each event in **one database transaction** (identity/conversation
  upserts, message + attachments, conversation touch, `ordercode:` matching), so
  a failure cannot leave half-written state. Dedupes on the external message
  ID; a duplicate delivery **repairs** denormalized state (preview, timestamp,
  missing order link) instead of no-oping. Attachment **metadata only**: media
  is never downloaded and Meta URLs may expire.
- Status receipts (delivered/read/failed) that arrive **before** the send API
  response reveals the real message ID are parked
  (`CommunicationPendingStatus`) and applied monotonically when the ID is
  known — a READ message is never downgraded by a late DELIVERED.
- Messenger echo handling: for an outgoing Page message the Page is the
  sender and **the customer is the recipient** — `recipient.id` is the
  customer's PSID. Instagram echoes are detected via `is_echo` or by the
  account being the sender.
- Returns 200 promptly (also for ignored/duplicate deliveries) and **500 only
  on a transient database failure** so Meta retries.

## The `ordercode:<ORDER_CODE>` convention

Staff link a conversation to an order by sending a message whose text **begins**
with `ordercode:` (case-insensitive) followed by the **human-readable order
code exactly as displayed in BMS** (`Order.code`, e.g. `ORD-000123`) — from
Meta Business Suite, or from the in-app chat composer. Additional message text
after the code is allowed and is delivered to the customer normally, e.g.
`ordercode:ORD-000123 Your parcel will be dispatched tomorrow.`

**Never use the internal database ID** (`Order.id`) for this workflow — it is
not displayed anywhere staff copy from, and the matching never resolves a
token as a database ID. (The legacy `orderid:` prefix is still recognised so
old reference messages keep being flagged, but its token is resolved as an
order code only.)

When Meta delivers the outgoing echo (Messenger/Instagram), the webhook:

1. parses the first non-whitespace token after the colon — the **order code**;
   the reference must be at the very beginning of the message (leading
   whitespace is ignored; a reference in the middle of a sentence is not a
   reference). Meta's message ID is never used as an identifier here;
2. resolves the code **within the connected account's store only**, using the
   order-code conventions (exact match, case-insensitive) — an order of
   another store never matches, and the lookup does not reveal whether the
   code exists elsewhere;
3. links the customer-side identity to the order's customer — unless the
   identity is already linked to a different customer, in which case the
   conflict is recorded on the identity and the existing link stays unchanged;
4. associates the message and (if not already linked) the conversation with
   the order in the messaging tables, storing the order's internal ID as the
   relational key.

The same matching also runs when a reference is sent from the **in-app
composer** (after Meta confirms the send), so it works even if no echo ever
arrives; matching is idempotent across echo, composer, retries and duplicate
webhook deliveries. WhatsApp has no outgoing-echo events, so webhook matching
is Messenger/Instagram only.

The reference message itself is always stored (traceability) but flagged
`isSystemReference` and **hidden from the normal conversation display**. If the
reference is empty/malformed, the code does not exist, belongs to another
store, or is ambiguous within the connected store, **no order association is
created** — the message is still stored and flagged. If the order has no
customer, nothing is force-matched beyond the order association.

## Customer identity linking

Identities (`PSID`/`IGSID`) are unique **per account** — never assumed globally
unique. Incoming messages match identities strictly by
`(accountId, externalUserId)`; **display names and usernames are never used to
match customers, and customers are never merged automatically**. Staff with
`communications.identity.manage` in the account's store can explicitly link an
unmatched identity to a customer on the customer page, or unlink a linked one.
Reassignment is always two explicit steps (unlink → link); an already-linked
identity can never be silently reassigned. One customer may hold many
identities across Pages and platforms.

## Direct Meta inbox links

`src/features/communications/domain/inbox-url.ts` is the single, isolated URL
strategy. In order of confidence:

1. A **verified URL** cached on the conversation wins.
2. A **direct thread deep link** is built only from a conversation/thread ID
   actually returned by the official Page Conversations API
   (`GET /{page-id}/conversations?user_id=…&platform=messenger|instagram`) using
   the account's stored **Meta Business ID** and asset ID:
   `https://business.facebook.com/latest/inbox/all?asset_id=…&business_id=…&thread_type=FB_MESSAGE|IG_MESSAGE&selected_item_id=<thread-id>`.
3. Otherwise a **fallback link to the asset's inbox**.
4. Otherwise the UI shows a clear **unavailable state** — never a broken link.

The Page Conversations API lookup happens **at click time only**: while
rendering, customer and order pages build links strictly from stored fields. If
a conversation has no resolved thread ID yet but its account is connected, the
"Open in Meta Inbox" link points at `/api/meta/inbox-link/<conversationId>`,
which re-checks `communications.history.view` in the conversation's store,
resolves the thread ID through the Conversations API once, caches it on the
conversation record and redirects to the best available URL — or renders a
plain "inbox link unavailable" page when nothing can be resolved. The Graph
API is therefore asked at most once per conversation, ever, and never during a
page render.

**Limitations, stated honestly:** Meta does not officially document this
Business Suite deep-link parameter set; it is implemented as a best-effort Meta
UI deep link that may change without notice, and it has **not been verified
against a real connected Meta account in this codebase's test suite** (all
Graph API responses in tests are mocked). The Conversations API resolution is
best-effort and degrades to the fallback link on permission gaps. WhatsApp
has a different inbox mechanism and is deliberately excluded from this URL
strategy.

## Communication history in BMS

- **Customer detail** shows a Communication history card: platform, connected
  account + store, identity, recent messages with direction, text, timestamps
  and attachment indicators, plus the Open in Meta Inbox action — and the
  identity link/unlink controls for authorized staff.
- **Order detail** gains a Communication tab when captured history is linked to
  the order.
- Visibility is enforced server-side: conversations are returned only from
  stores where the viewer holds `communications.history.view` — a customer may
  have conversations across several stores and the active store alone never
  decides.

## Permissions

| Key | Scope | Purpose |
| --- | --- | --- |
| `meta.settings.view` | STORE (active store) | Read the store's connected accounts and webhook guidance. |
| `meta.settings.manage` | STORE, elevated | Connect/disconnect/test accounts and edit account settings, in the account's own store. |
| `communications.history.view` | STORE (assigned stores) | Read captured conversation history of the granted stores. |
| `communications.identity.manage` | STORE, elevated (account's store) | Link/unlink identities to customers. |

The permission catalogue (`src/lib/permissions/catalogue.ts`) is the source of
truth; roles adopt new keys through the existing seed/adoption mechanism
(`npm run db:seed:dev` re-run upserts them; the role editor upserts on save).

## Troubleshooting

- **Settings page shows "App not configured"** — set `META_APP_ID`,
  `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` and `PUBLIC_BASE_URL`, restart.
- **Webhook never verifies** — the callback URL must be public HTTPS and the
  verify token in the dashboard must equal `META_WEBHOOK_VERIFY_TOKEN` exactly.
- **Webhook POSTs return 401** — the App Secret does not match the app that
  sent the payload (signature validation over raw bytes failed).
- **Messages stop arriving for one account** — check the account's two health
  axes on `/settings/meta`: "Credentials invalid" means the stored token failed
  verification (Reconnect); "Webhook subscription incomplete" means
  credentials are fine but the subscription is missing/failed — use **Retry
  webhook subscription** after confirming the app-level webhook fields include
  `messages, message_echoes, message_deliveries, message_reads`.
- **Settings page says credential encryption is NOT configured** — set a valid
  32-byte `COURIER_CREDENTIALS_ENCRYPTION_KEY` (see `.env.example`) and restart;
  OAuth/connect are blocked until then by design.
- **"Inbox link unavailable"** — set the account's Meta Business ID; without a
  resolvable conversation the link falls back to the asset inbox, and without
  an asset/business id no link is generated at all.
- **No messages for an Instagram account** — Instagram messaging requires the
  Professional account to be linked to its Page, `instagram_manage_messages`
  granted (App Review!), and the Instagram webhook fields enabled for the app.
