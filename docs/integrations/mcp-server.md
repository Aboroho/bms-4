# BMS MCP server (AI agent integration)

BMS exposes a secure [Model Context Protocol](https://modelcontextprotocol.io)
server inside the existing Next.js app — no new container, database, or
service. An agent runtime (Hermes, reached via Telegram by an administrator)
connects to it, reads catalogue/sales/stock information, and *proposes*
product content/media changes. Proposals become `ApprovalRequest`s in the
[approval engine](../architecture/approvals-engine.md); only a verified human
can approve and execute them, through the normal BMS commands.

Normative tool contract: [mcp-tools.md](./mcp-tools.md).

## Endpoint and transport

| Item | Value |
| --- | --- |
| URL | `POST /api/mcp` on the BMS origin (TLS terminated by the existing reverse proxy) |
| Transport | Streamable HTTP, **stateless**, JSON responses (`enableJsonResponse`) |
| SDK | `@modelcontextprotocol/sdk` `WebStandardStreamableHTTPServerTransport` |
| Sessions | none — a fresh server per request; pending approvals live in PostgreSQL |

The route handler (`src/app/api/mcp/route.ts`) is a thin transport adapter:
authenticate → rate-limit → build server → handle. All logic lives in
`src/features/agent/` and delegates to existing feature services through
their server barrels. MCP tool results use a stable envelope as both text
content and `structuredContent`:

```json
{ "success": true, "data": { "...": "..." }, "request_id": "..." }
{ "success": false, "error": { "code": "FORBIDDEN", "message": "..." }, "request_id": "..." }
```

Error codes: `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`,
`APPROVAL_REQUIRED`, `APPROVAL_EXPIRED`, `APPROVAL_ALREADY_USED`,
`PROPOSAL_CONFLICT`, `RESOURCE_VERSION_CONFLICT`, `RATE_LIMITED`,
`INTERNAL_ERROR`. Errors never contain stack traces, secrets, or PII;
unknown failures collapse to `INTERNAL_ERROR`.

## Authentication — two independent credentials

### 1. Agent service credential (Hermes → BMS)

Header `Authorization: Bearer <key>` (or `x-bms-agent-token`), compared in
constant time (SHA-256 digests) against `BMS_AGENT_API_KEY`.
`BMS_AGENT_API_KEY_PREVIOUS` is accepted as well during rotation (see
below). Without a valid key the endpoint answers `401 UNAUTHENTICATED`
before any tool runs.

The key identifies the *gateway*, never a human. Requests authenticated
only this way act as the configured agent service user
(`BMS_AGENT_USER_ID`) — a real, least-privilege BMS user that can read and
propose, but holds **no** `approvals.approve` permission and can never
approve or execute (the tool layer returns `APPROVAL_REQUIRED`, and the
approval engine independently enforces four-eyes).

### 2. Human identity assertion (gateway-signed, optional per request)

Telegram identity claims supplied by the model (`sender_id`,
`telegram_user_id`, `approved_by`, …) are **never trusted** — such arguments
do not exist on any tool. Instead, the trusted Hermes gateway — the
component that actually authenticated the Telegram sender and checked the
administrator allowlist — signs a short-lived assertion:

```
base64url(JSON claims) + "." + base64url(HMAC-SHA256(BMS_AGENT_ASSERTION_SECRET, payloadPart))
claims: { iss, aud, sub (Telegram user id), bmsUserId, iat, exp, jti }  (epoch seconds)
```

Sent as header `x-bms-actor-assertion`. BMS verifies, in order: signature
(timing-safe), issuer (`BMS_AGENT_ASSERTION_ISSUER`, default
`hermes-gateway`), audience (`BMS_AGENT_ASSERTION_AUDIENCE`, default
`bms-mcp`), lifetime ≤ 300 s, time window (60 s clock-skew allowance), and
single-use `jti` replay protection persisted in `AgentAssertionNonce`
(survives restarts). The asserted `bmsUserId` must be an active BMS user;
the effective actor for decision tools is that user, whose permissions are
re-checked server-side on every decision and execution.

Reference signer: `signActorAssertion` in
`src/features/agent/application/assertion.ts` (also used by tests) — the
gateway bridge can implement the same format in any language.

> **Limitation, stated plainly:** if Hermes cannot mint these assertions,
> BMS cannot verify *which* Telegram user is acting, and does not claim to.
> In that configuration the agent can read and propose, and humans approve
> in the BMS admin UI (`/approvals`, normal BMS session login) instead.
> There is no weaker fallback: decision tools refuse service-only callers.

### Authorization model

A tool call is authorized only when **all** hold:

1. valid service credential (above);
2. the tool is in the fixed catalogue of 15 tools — there is no generic
   execute/SQL/DB tool, and unknown tools do not exist;
3. the tool's capability is enabled in the agent capability ceiling
   (`src/features/agent/domain/capabilities.ts`) — an admin/super-admin
   bypass on the underlying user never widens it;
4. the effective BMS actor (agent service user, or assertion-verified
   human) holds the underlying BMS permission, re-checked inside the
   application services and business commands themselves;
5. decision/execution tools additionally require a verified human
   assertion (actor kind `HUMAN`).

Explicitly denied to the agent, initial release: price/cost edits and cost
visibility, product delete/archive/status/SKU/variant/supplier changes,
inventory adjustments/transfers, order modification, purchase-order
creation/confirmation, media/folder deletion, user/permission management,
configuration changes, ad campaign publishing or spending.

## Rate limiting

Per-actor fixed-window limiting (in-memory per instance):
`BMS_MCP_RATE_LIMIT_PER_MINUTE` (default 120, clamped ≤ 10000). Excess
requests get `429 RATE_LIMITED`. This is an abuse brake for the single BMS
instance, not a distributed quota.

## Environment variables (placeholders only — never commit real values)

Add to the deployment environment (Dokploy/secrets), mirroring
`.env.example`:

```dotenv
# MCP agent integration — generate long random values per deployment.
BMS_AGENT_API_KEY=""
# Rotation: set PREVIOUS to the outgoing key while clients move over.
BMS_AGENT_API_KEY_PREVIOUS=""
# Dedicated least-privilege BMS user the agent acts as (no approvals.approve).
BMS_AGENT_USER_ID=""
# HMAC secret shared only with the Hermes gateway bridge.
BMS_AGENT_ASSERTION_SECRET=""
BMS_AGENT_ASSERTION_ISSUER="hermes-gateway"
BMS_AGENT_ASSERTION_AUDIENCE="bms-mcp"
# Optional abuse brake (default 120/minute/actor).
BMS_MCP_RATE_LIMIT_PER_MINUTE="120"
# Approval proposal lifetime is configured separately:
BMS_APPROVAL_TTL_HOURS="72"
```

## Setting up the agent service user

Create a dedicated BMS user (e.g. `Hermes Agent`) with only:

- `products.view`, `products.content.edit`, `products.media.manage`
  (proposals re-check these at validation *and* execution),
- `products.lookup` if read-only search should work without full view,
- `approvals.view` (to read pending proposal previews),
- store-scoped read keys as needed: `reports.sales.view`,
  `reports.purchases.view`, `inventory.stock.view`/`inventory.view` in the
  relevant stores.

Never grant: `approvals.approve`, any cost permission
(`products.costs.*`, `inventory.cost.view`), anything destructive. The
user is a normal BMS user; disable it to cut off agent access immediately
(credential rotation below also applies).

## Hermes configuration (conceptual)

Point the Hermes MCP client at the streaming HTTP endpoint:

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

For human approvals from Telegram, the Hermes *gateway* (not the model)
must, after authenticating the Telegram sender and checking its admin
allowlist, mint an assertion for that administrator's BMS user id and
attach it to the `approve_pending_change` / `reject_pending_change` calls
as `x-bms-actor-assertion`. Approval prompts in Telegram should show the
exact reference (`APR-…`) and the preview from `get_pending_approval` —
never a bare yes/no.

## Key rotation

1. Generate a new `BMS_AGENT_API_KEY`; set `BMS_AGENT_API_KEY_PREVIOUS` to
   the current key and `BMS_AGENT_API_KEY` to the new one; redeploy/restart.
2. Switch Hermes to the new key; verify a tools/list call.
3. Remove `BMS_AGENT_API_KEY_PREVIOUS`; redeploy/restart.
4. Assertion secret rotation is zero-downtime-hostile by design (assertions
   live ≤ 300 s): set the new `BMS_AGENT_ASSERTION_SECRET` on both sides in
   the same change window; in-flight assertions simply expire.

No MCP secret is ever logged, returned in a tool result, or exposed to the
browser. Service keys are compared via SHA-256 digests with
`timingSafeEqual`.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `503 INTERNAL_ERROR` "endpoint is disabled" | `BMS_AGENT_API_KEY` unset | Configure env (above) |
| `503` "agent service user missing" | `BMS_AGENT_USER_ID` unset/not found | Create the service user, set the id |
| `401 UNAUTHENTICATED` on every call | wrong/rotated key | Check rotation state both sides |
| `401` only on approve/reject | assertion missing/invalid/expired/replayed | Gateway must mint a fresh assertion per decision; check clock sync (≤300 s lifetime) |
| `APPROVAL_REQUIRED` | service identity calling a decision tool | Expected without assertion — approve via gateway assertion or `/approvals` UI |
| `FORBIDDEN` on read tools | service user lacks the underlying BMS permission (or store assignment) | Adjust the service user's roles, not the tool |
| `RESOURCE_VERSION_CONFLICT` / item `CONFLICTED` | product changed after proposal | Re-propose against current data; never force |
| `APPROVAL_EXPIRED` | proposal older than `BMS_APPROVAL_TTL_HOURS` | Create a fresh proposal |
| `429 RATE_LIMITED` | per-minute budget exhausted | Slow down; raise `BMS_MCP_RATE_LIMIT_PER_MINUTE` if legitimate |
| Tools list empty/connection resets | TLS/proxy or origin allowlist | MCP is plain Streamable HTTP POST; ensure the proxy forwards `/api/mcp` and JSON bodies |
