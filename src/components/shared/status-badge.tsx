const LABELS: Record<string, string> = {
  ACTIVE: "Active", INACTIVE: "Inactive", ARCHIVED: "Archived", PENDING: "Pending", PRE_ORDER: "Pre-order",
  ON_HOLD: "On hold", CONFIRMED: "Confirmed", READY_TO_DISPATCH: "Ready to dispatch", DISPATCHED: "Dispatched",
  DELIVERED: "Delivered", PARTIALLY_DELIVERED: "Partially delivered", RETURN_PROCESSING: "Return processing",
  RETURNED: "Returned", DAMAGED: "Damaged", EXCHANGE_PROCESSING: "Exchange processing", PARTIALLY_EXCHANGED: "Partially exchanged",
  EXCHANGED: "Exchanged", CANCELLED: "Cancelled", PARTIALLY_RECEIVED: "Partially received", RECEIVED: "Received",
  DRAFT: "Draft", IN_TRANSIT: "In transit", UNKNOWN: "Unknown", UNSETTLED: "Unsettled", IN_PAYMENT: "In payment",
  SETTLED: "Settled", NOT_APPLICABLE: "Not applicable", FAILED: "Failed", PAID: "Paid", PICKED_UP: "Picked up",
};

function cssStatus(status: string): string {
  const normalized = status.toLowerCase().replaceAll("_", "-");
  return `status-${normalized}`;
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`status-badge ${cssStatus(status)}`}><span className="status-dot" />{LABELS[status] ?? status.replaceAll("_", " ")}</span>;
}
