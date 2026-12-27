/**
 * Reply-quote snapshot derivation — pure domain logic shared by the webhook
 * store (native customer replies) and the composer send pipeline (staff
 * replies). The snapshot is always derived SERVER-SIDE from the stored
 * original message; the client only ever supplies the original message's id,
 * never these display values.
 */

export type ReplyPreviewSource = {
  text: string | null;
  messageType: string;
  attachments: Array<{ type: string; filename: string | null }>;
};

/** Attachment kind → human label for quote previews of attachment-only messages. */
const ATTACHMENT_LABELS: Record<string, string> = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  sticker: 'Sticker',
  document: 'Document',
  file: 'File',
};

/**
 * Short preview text for a quoted message: the message text when present
 * (truncated for storage), otherwise a sensible attachment label (with the
 * filename for documents/files), otherwise a generic label. Never empty.
 */
export function replyPreviewText(source: ReplyPreviewSource): string {
  const text = source.text?.trim() ?? '';
  if (text.length > 0) return text.slice(0, 200);
  const first = source.attachments[0];
  if (first) {
    const label = ATTACHMENT_LABELS[first.type] ?? 'Attachment';
    const filename = first.filename?.trim() ?? '';
    return (first.type === 'document' || first.type === 'file') && filename ? `${label}: ${filename.slice(0, 120)}` : label;
  }
  if (source.messageType === 'template') return 'Template message';
  return 'Message';
}

/**
 * Sender label for a quoted message snapshot. Outbound quotes credit the
 * staff sender (or the Page/account); inbound quotes credit the customer
 * (linked customer/profile name when known, else the neutral label).
 */
export function replySenderLabel(params: {
  direction: 'INBOUND' | 'OUTBOUND';
  sentByName: string | null;
  customerDisplayName: string | null;
}): string {
  if (params.direction === 'OUTBOUND') return params.sentByName?.trim() || 'Page';
  return params.customerDisplayName?.trim() || 'Customer';
}
