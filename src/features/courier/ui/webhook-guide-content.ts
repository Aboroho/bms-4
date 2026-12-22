
import { can } from '@/lib/auth/authorize';/**
 * Provider webhook documentation shown in the settings guide.
 *
 * Everything here describes *this application's implemented behaviour* for the
 * provider — the headers it checks, the payload shapes its adapter parses, the
 * status aliases it normalises and what each notification actually changes. It
 * is deliberately data, not prose in a component, so the guide and the adapter
 * can be compared side by side.
 */

export type WebhookGuideHeader = { header: string; required: boolean; note: string };

export type WebhookGuideNotification = {
  type: string;
  required: string[];
  optional: string[];
  effect: string;
  example: string;
};

export type WebhookGuideStatusRow = {
  raw: string;
  normalized: 'booked' | 'in_transit' | 'delivered' | 'partial_delivered' | 'returned' | 'cancelled' | 'unknown';
  courierStatus: string;
  effect: string;
};

export type WebhookProviderGuide = {
  providerId: string;
  title: string;
  summary: string;
  headers: WebhookGuideHeader[];
  acknowledgement: string[];
  behaviour: string[];
  notifications: WebhookGuideNotification[];
  statuses: WebhookGuideStatusRow[];
  limitations: string[];
};

const STEADFAST_DELIVERY_STATUS_EXAMPLE = `{
  "notification_type": "delivery_status",
  "consignment_id": 123456,
  "invoice": "ORD-000123",
  "cod_amount": 1060,
  "delivery_status": "delivered",
  "delivery_charge": 70,
  "tracking_message": "Delivered to the customer",
  "updated_at": "2026-12-19 11:20:00",
  "event_id": "evt_8f14e45f"
}`;

const STEADFAST_TRACKING_UPDATE_EXAMPLE = `{
  "notification_type": "tracking_update",
  "consignment_id": 123456,
  "invoice": "ORD-000123",
  "tracking_code": "SF-99887766",
  "tracking_message": "Rider is on the way",
  "updated_at": "2026-12-19 09:05:00",
  "event_id": "evt_track_5521"
}`;

const STEADFAST_CONSIGNMENT_UPDATE_EXAMPLE = `{
  "notification_type": "consignment_update",
  "consignment_id": 123456,
  "invoice": "ORD-000123",
  "changed": ["recipient_phone", "delivery_address"],
  "values": { "recipient_phone": "01712345678", "delivery_address": "New address" },
  "updated_at": "2026-12-19 10:00:00",
  "event_id": "evt_consignment_7712"
}`;

const STEADFAST_REFERENCE_EXAMPLE = `{
  "notification_type": "return_request",
  "consignment_id": 123456,
  "invoice": "ORD-000123",
  "tracking_message": "Customer requested a return",
  "updated_at": "2026-12-19 12:00:00",
  "event_id": "evt_return_3391"
}`;

const steadfastGuide: WebhookProviderGuide = {
  providerId: 'steadfast',
  title: 'Steadfast webhook guide',
  summary:
    'Steadfast posts JSON notifications to this application. Every delivery is authenticated with a bearer token plus an HMAC-SHA256 signature over the exact raw body, and each attempt — accepted or rejected — is retained for review.',
  headers: [
    { header: 'Content-Type: application/json', required: true, note: 'The body must be a single JSON object. Malformed JSON is rejected with 400 and retained in the audit trail.' },
    { header: 'Authorization: Bearer <webhook token>', required: true, note: 'Compared in constant time against the stored webhook secret (or STEADFAST_WEBHOOK_TOKEN when the environment supplies it). The token itself is never stored in the audit trail.' },
    { header: 'X-Signature: <64 hex characters>', required: true, note: 'HMAC-SHA256 of the exact bytes received, keyed with the same webhook token. A missing or malformed signature is rejected with 401.' },
    { header: 'Idempotency-Key', required: false, note: 'Recognised on transport retries. The provider event ID stays the authoritative identity; reusing a key with a different body is recorded as a conflict (409) instead of being silently deduplicated.' },
    { header: 'User-Agent: Steadfast-Webhook/1.0', required: false, note: 'Retained in the request audit so deliveries can be traced back to the sender.' },
  ],
  acknowledgement: [
    '2xx acknowledges the notification. This includes an already-processed duplicate and an event kept for review because no consignment matched: retrying those would not change anything.',
    '4xx means the request will not be retried: invalid credentials (401), oversized body (413), malformed JSON (400), unsupported payload shape (400), unknown or non-webhook provider (404), and an idempotency-key conflict (409).',
    '5xx means this application could not finish processing. Steadfast should retry — its documented schedule is roughly 30 seconds, then about 2 minutes, three attempts in total. The retry is stored as a separate attempt linked to the same event.',
    'Requests larger than 256 KB are refused before they are buffered; the attempt is recorded without the body.',
  ],
  behaviour: [
    'Signature verification runs over the exact raw bytes before any event is stored, so whitespace and key order matter. Do not re-serialise the body before signing.',
    'The provider event ID (event_id) is the logical identity. Without one, a SHA-256 of the body identifies the event. Replayed deliveries of the same event are acknowledged and never applied twice.',
    'Parcels are matched on provider + consignment ID only. When the invoice or tracking code disagrees with the saved parcel, nothing is applied: the event is retained and the order is flagged for review.',
    'Delivery status events update the courier dimension only. Internal order and line statuses are never changed by a webhook; a delivery report that disagrees with recorded line outcomes raises the attention flag.',
    'A courier-reported delivery charge is recorded as an order charge with a stable provider reference, so a retry updates the same row. The customer-facing delivery charge on the order is never overwritten.',
    'Stale or out-of-order events (older provider timestamps than the last applied report) are stored, flagged and ignored for status purposes.',
    'Approval-pending, hold, exceptional, lost, damaged and unrecognised statuses are retained verbatim but never read as a confirmed delivery, cancellation or return.',
    'Every attempt is audited separately from the logical event, including rejected ones. Staff can replay an authenticated, unmatched event after linking the consignment; a replay is audited as its own attempt.',
  ],
  notifications: [
    {
      type: 'delivery_status',
      required: ['notification_type', 'consignment_id', 'delivery_status'],
      optional: ['invoice', 'cod_amount', 'delivery_charge', 'tracking_code', 'tracking_message', 'updated_at', 'event_id'],
      effect:
        'Normalises the raw status, applies a legal courier-status move, keeps the raw status and provider timestamp, appends the tracking message to the order history, records the courier delivery charge when one is reported, and raises the delivery-attention flag when the report disagrees with recorded line outcomes.',
      example: STEADFAST_DELIVERY_STATUS_EXAMPLE,
    },
    {
      type: 'tracking_update',
      required: ['notification_type', 'consignment_id'],
      optional: ['invoice', 'tracking_code', 'tracking_message', 'updated_at', 'event_id'],
      effect:
        'Stores the message and provider timestamp on the consignment and appends the message to the order delivery history. It never changes the courier status, order status, line status or money.',
      example: STEADFAST_TRACKING_UPDATE_EXAMPLE,
    },
    {
      type: 'consignment_update',
      required: ['notification_type', 'consignment_id', 'changed'],
      optional: ['invoice', 'values', 'updated_at', 'event_id'],
      effect:
        'Keeps the changed courier-side fields and their values on the consignment and flags the order for staff review. Internal customer and order details are never overwritten by a consignment update.',
      example: STEADFAST_CONSIGNMENT_UPDATE_EXAMPLE,
    },
    {
      type: 'return_list_accepted, payment_request, cancel_request, return_request, pickup_request, user_update',
      required: ['notification_type', 'consignment_id'],
      optional: ['invoice', 'tracking_message', 'updated_at', 'event_id'],
      effect:
        'Retained for reference and visible in the audit trail, with no automated business operation. This application does not create payments, returns, cancellations, pickups or user changes from these notifications; staff perform those in the relevant screen.',
      example: STEADFAST_REFERENCE_EXAMPLE,
    },
  ],
  statuses: [
    { raw: 'in_review, pending, booked, accepted, pickup_pending', normalized: 'booked', courierStatus: 'BOOKED', effect: 'Parcel accepted; no final outcome.' },
    { raw: 'delivery_processing, cod_processing, picked, picked_up, in_transit, transit, out_for_delivery', normalized: 'in_transit', courierStatus: 'IN_TRANSIT', effect: 'Parcel is moving; no final outcome.' },
    { raw: 'partial_delivered_return_proccessing, partial_delivered_return_rider_assigned, cancelled_return_proccessing, cancelled_return_rider_assigned', normalized: 'in_transit', courierStatus: 'IN_TRANSIT', effect: 'Return leg in progress; not a completed return.' },
    { raw: 'delivered', normalized: 'delivered', courierStatus: 'DELIVERED', effect: 'Confirmed delivery. The courier dimension moves; line outcomes stay with staff.' },
    { raw: 'partial_delivered, partially_delivered', normalized: 'partial_delivered', courierStatus: 'PARTIAL_DELIVERED', effect: 'Confirmed partial delivery. Courier status and tracking only.' },
    { raw: 'cancelled, canceled', normalized: 'cancelled', courierStatus: 'CANCELLED', effect: 'Confirmed cancellation by the courier.' },
    { raw: 'partial_delivered_return_received, cancelled_return_received, returned, return, returned_to_merchant', normalized: 'returned', courierStatus: 'RETURNED', effect: 'Returned to the merchant; a physical receipt still has to be recorded by staff.' },
    { raw: 'delivered_approval_pending, partial_delivered_approval_pending, cancelled_approval_pending, unknown_approval_pending', normalized: 'unknown', courierStatus: 'UNKNOWN (raw retained, review required)', effect: 'Awaiting approval — not a confirmed delivery, partial delivery or cancellation.' },
    { raw: 'hold', normalized: 'unknown', courierStatus: 'UNKNOWN (raw retained, review required)', effect: 'Paused; not an outcome.' },
    { raw: 'exceptional, lost, damaged, unknown, anything unrecognised', normalized: 'unknown', courierStatus: 'UNKNOWN (raw retained, review required)', effect: 'Stored verbatim and flagged; never treated as delivered, cancelled or returned.' },
  ],
  limitations: [
    'The live Steadfast account has not been exercised end to end from this deployment; verify the token, signature and payload shapes in a controlled test before go-live.',
    'Webhook delivery is at-least-once and unordered. Duplicate and stale events are expected and handled, but the order remains a live operational record until staff record the outcome.',
  ],
};

const demoGuide: WebhookProviderGuide = {
  providerId: 'demo',
  title: 'Demo courier webhook guide',
  summary:
    'The demo courier exists for development and testing only. It walks a parcel through a scripted journey and posts the same signed payload shape the application uses in tests.',
  headers: [
    { header: 'Content-Type: application/json', required: true, note: 'The simulator sends a single JSON object.' },
    { header: 'X-Demo-Signature: <64 hex characters>', required: true, note: 'HMAC-SHA256 of the exact raw body with the known demo secret. The demo provider has no bearer token.' },
  ],
  acknowledgement: [
    '2xx acknowledges the event, including duplicates and events kept for review.',
    '4xx rejects the request (bad signature, malformed JSON, oversized body, or the demo provider used outside a development build — 403).',
    '5xx means processing failed and the event can be retried.',
  ],
  behaviour: [
    'The simulator posts through the same webhook processor as a live provider, so matching, idempotency and auditing behave identically.',
    'Events are matched by provider + consignment ID; the tracking code is a consistency check.',
  ],
  notifications: [
    {
      type: 'delivery_status',
      required: ['trackingCode', 'status'],
      optional: ['consignment_id', 'invoice', 'note', 'occurredAt', 'eventId'],
      effect: 'Applies a legal courier-status move, keeps the message in the order history and records the delivery charge when one is reported.',
      example: `{
  "trackingCode": "DEMO-12345678",
  "consignment_id": "DEMO-C-0001",
  "status": "delivered",
  "note": "Delivered to the customer",
  "occurredAt": "2026-12-19T11:20:00.000Z",
  "eventId": "DEMO-12345678:delivered:2026-12-19T11:20:00.000Z"
}`,
    },
  ],
  statuses: [
    { raw: 'booked', normalized: 'booked', courierStatus: 'BOOKED', effect: 'Parcel accepted.' },
    { raw: 'in_transit', normalized: 'in_transit', courierStatus: 'IN_TRANSIT', effect: 'Parcel is moving.' },
    { raw: 'delivered', normalized: 'delivered', courierStatus: 'DELIVERED', effect: 'Confirmed delivery; line outcomes stay with staff.' },
    { raw: 'partial_delivered', normalized: 'partial_delivered', courierStatus: 'PARTIAL_DELIVERED', effect: 'Confirmed partial delivery.' },
    { raw: 'returned', normalized: 'returned', courierStatus: 'RETURNED', effect: 'Returned to the merchant.' },
    { raw: 'cancelled', normalized: 'cancelled', courierStatus: 'CANCELLED', effect: 'Confirmed cancellation.' },
  ],
  limitations: [
    'Development builds only. The provider and its webhook endpoint are refused in production.',
    'The demo courier does not call any external service; it only exercises the internal workflow.',
  ],
};

const PROVIDER_GUIDES: Record<string, WebhookProviderGuide> = {
  steadfast: steadfastGuide,
  demo: demoGuide,
};

/** Generic guide for a registered provider without provider-specific details. */
export function webhookGuideFor(providerId: string): WebhookProviderGuide | null {
  return PROVIDER_GUIDES[providerId] ?? null;
}

export const SHARED_WEBHOOK_GUIDE_SECTIONS: Array<{ title: string; bullets: string[] }> = [
  {
    title: 'Authentication',
    bullets: [
      'The adapter verifies the request against the exact raw body before anything is parsed or stored.',
      'Steadfast compares the bearer token in constant time and requires a valid HMAC-SHA256 X-Signature over the raw bytes.',
      'A request that fails authentication is rejected with 401, and the attempt — including the credential-header presence and the failure reason, but never the token — is retained for review.',
    ],
  },
  {
    title: 'Retry and duplicate handling',
    bullets: [
      'The provider event ID is the logical identity. Replays are acknowledged with 2xx and never applied twice.',
      'A transport idempotency key reused with a different body is a conflict: the second body is retained and flagged, and the provider receives 409.',
      'Processing failures answer 5xx so the provider retries, and each HTTP attempt is stored as its own row linked to the same event.',
    ],
  },
  {
    title: 'What the application will not do',
    bullets: [
      'A webhook never changes order or line status, never creates a payment, refund, return, exchange, inventory movement or customer change, and never overwrites the customer-facing delivery charge.',
      'Notification types without an implemented workflow are retained for reference rather than guessed at.',
      'Raw request bodies, transport headers and provider payloads are only revealed to a user who holds the dedicated raw webhook data permission.',
    ],
  },
];
