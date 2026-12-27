/**
 * Attachment policy for chat media — pure domain logic (no I/O), shared by
 * the upload endpoint, the send command, inbound hydration validation and
 * the composer’s file picker.
 *
 * Two independent layers:
 *
 *  1. SNIFFING — the real content type is derived from the file’s magic
 *     bytes, never from the browser-declared MIME type or filename. Anything
 *     unrecognized (executables, scripts, markup/SVG, archives we cannot
 *     classify) is rejected.
 *
 *  2. PLATFORM LIMITS — each provider accepts different kinds/formats/sizes.
 *     WhatsApp Cloud API: image (JPEG/PNG ≤5MB), video (MP4/3GP ≤16MB),
 *     audio (AAC/MP3/OGG/AMR ≤16MB), document (PDF/Office ≤100MB platform
 *     cap), sticker (WEBP ≤500KB). Messenger/Instagram (Page Send API
 *     attachment upload): ≤25MB across image/audio/video/file.
 *     BMS additionally applies an operational cap (default 25MB) so a
 *     100MB provider allowance cannot exhaust memory/disk here; the
 *     effective limit is always min(platform cap, operational cap).
 */

export type AttachmentKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';
export type AttachmentPlatform = 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';

/** BMS operational ceiling for a single attachment (either direction). */
export const OPERATIONAL_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Absolute ceiling for inbound hydration streaming (WhatsApp documents). */
export const INBOUND_HARD_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
/** Attachments per outgoing message batch (composer + server agree). */
export const MAX_ATTACHMENTS_PER_SEND = 10;

const MB = 1024 * 1024;

export type PlatformAttachmentLimits = {
  maxBytesByKind: Record<AttachmentKind, number>;
  /** Accepted sniffed MIME types per kind (webosted image handled as sticker on WhatsApp). */
  allowedMimeByKind: Record<AttachmentKind, string[]>;
};

export const PLATFORM_ATTACHMENT_LIMITS: Record<AttachmentPlatform, PlatformAttachmentLimits> = {
  WHATSAPP: {
    maxBytesByKind: {
      image: 5 * MB,
      video: 16 * MB,
      audio: 16 * MB,
      document: OPERATIONAL_MAX_ATTACHMENT_BYTES, // platform allows 100MB; BMS cap governs
      sticker: 500 * 1024,
    },
    allowedMimeByKind: {
      image: ['image/jpeg', 'image/png'],
      video: ['video/mp4', 'video/3gpp'],
      audio: ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/amr'],
      document: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'text/plain',
      ],
      sticker: ['image/webp'],
    },
  },
  MESSENGER: {
    maxBytesByKind: {
      image: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      video: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      audio: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      document: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      sticker: 0, // unsupported — validation always fails for stickers here
    },
    allowedMimeByKind: {
      image: ['image/jpeg', 'image/png', 'image/gif'],
      video: ['video/mp4', 'video/quicktime'],
      audio: ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/mp4', 'audio/aac'],
      document: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/zip',
        'text/plain',
        'text/csv',
      ],
      sticker: [],
    },
  },
  INSTAGRAM: {
    // Instagram messaging runs through the linked Page’s Send API in this
    // integration (never the standalone Instagram Login API), so upload
    // limits mirror Messenger minus GIF images.
    maxBytesByKind: {
      image: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      video: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      audio: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      document: OPERATIONAL_MAX_ATTACHMENT_BYTES,
      sticker: 0,
    },
    allowedMimeByKind: {
      image: ['image/jpeg', 'image/png'],
      video: ['video/mp4', 'video/quicktime'],
      audio: ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/mp4', 'audio/aac'],
      document: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/zip',
        'text/plain',
        'text/csv',
      ],
      sticker: [],
    },
  },
};

export type SniffedAttachment = { mimeType: string; kind: AttachmentKind };

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = start; i < start + length && i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

const ZIP_OFFICE_BY_EXT: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const OLE_OFFICE_BY_EXT: Record<string, string> = {
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
};

function extensionOf(filename: string | null | undefined): string {
  if (!filename) return '';
  const match = /\.([a-z0-9]{1,10})$/i.exec(filename.trim());
  return match ? match[1]!.toLowerCase() : '';
}

/**
 * Derives the real content type from magic bytes. Returns null for anything
 * unrecognized or unsafe (executables, markup, scripts, empty files).
 * ZIP- and OLE-based Office formats are classified by extension because
 * their containers are shared (docx/xlsx/pptx are all ZIP).
 */
export function sniffAttachment(bytes: Uint8Array, filename?: string | null): SniffedAttachment | null {
  if (!bytes || bytes.length === 0) return null;
  const ext = extensionOf(filename);

  // Markup/script/XML/SVG payloads are never legitimate chat attachments
  // here — reject before any text heuristics.
  if (bytes[0] === 0x3c) return null; // '<'

  // PNG
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mimeType: 'image/png', kind: 'image' };
  }
  // JPEG
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', kind: 'image' };
  }
  // GIF
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) {
    return { mimeType: 'image/gif', kind: 'image' };
  }
  // RIFF: WEBP image or WAV audio
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF') {
    if (ascii(bytes, 8, 4) === 'WEBP') return { mimeType: 'image/webp', kind: 'image' };
    if (ascii(bytes, 8, 4) === 'WAVE') return { mimeType: 'audio/wav', kind: 'audio' };
    return null;
  }
  // ISO BMFF (MP4/MOV/3GP/M4A): brand at offset 8
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4);
    if (brand.startsWith('3gp')) return { mimeType: 'video/3gpp', kind: 'video' };
    if (brand === 'M4A ' || brand === 'M4B ' || brand === 'M4P ') return { mimeType: 'audio/mp4', kind: 'audio' };
    if (brand === 'qt  ') return { mimeType: 'video/quicktime', kind: 'video' };
    return { mimeType: 'video/mp4', kind: 'video' };
  }
  // MP3: ID3 tag or MPEG audio framesync
  if ((bytes.length >= 3 && ascii(bytes, 0, 3) === 'ID3') || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) {
    return { mimeType: 'audio/mpeg', kind: 'audio' };
  }
  // OGG container
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === 'OggS') return { mimeType: 'audio/ogg', kind: 'audio' };
  // AMR audio
  if (bytes.length >= 6 && ascii(bytes, 0, 6) === '#!AMR\n') return { mimeType: 'audio/amr', kind: 'audio' };
  // AAC ADTS frame (0xFFF sync, layer bits 00) — only when extension agrees,
  // since the sync pattern overlaps MP3; check before generic MP3 path would
  // have matched anyway, so this is reached only for non-frame-sync data.
  // PDF
  if (bytes.length >= 5 && ascii(bytes, 0, 5) === '%PDF-') return { mimeType: 'application/pdf', kind: 'document' };
  // ZIP container (Office Open XML or plain zip)
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const office = ZIP_OFFICE_BY_EXT[ext];
    if (office) return { mimeType: office, kind: 'document' };
    if (ext === 'zip' || ext === '') return { mimeType: 'application/zip', kind: 'document' };
    return null; // a ZIP disguised with a non-document extension
  }
  // OLE compound file (legacy Office doc/xls/ppt)
  if (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  ) {
    const office = OLE_OFFICE_BY_EXT[ext];
    return office ? { mimeType: office, kind: 'document' } : null;
  }
  // Plain text documents (txt/csv/log/md) — sampled, NUL-free, valid UTF-8.
  if (['txt', 'csv', 'log', 'md'].includes(ext)) {
    const sample = bytes.subarray(0, Math.min(bytes.length, 8192));
    if (sample.includes(0)) return null;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample);
    } catch {
      return null;
    }
    return { mimeType: ext === 'csv' ? 'text/csv' : 'text/plain', kind: 'document' };
  }
  return null;
}

export type AttachmentValidation =
  | { ok: true; kind: AttachmentKind; mimeType: string; maxBytes: number }
  | { ok: false; reason: string };

/**
 * Validates a sniffed attachment against one platform’s rules. WhatsApp
 * WEBP images are stickers (only ≤500KB WEBP), never regular images.
 */
export function validateAttachmentForPlatform(
  platform: AttachmentPlatform,
  sniffed: SniffedAttachment,
  sizeBytes: number,
  operationalMaxBytes: number = OPERATIONAL_MAX_ATTACHMENT_BYTES,
): AttachmentValidation {
  const limits = PLATFORM_ATTACHMENT_LIMITS[platform];
  let kind = sniffed.kind;
  const { mimeType } = sniffed;
  if (platform === 'WHATSAPP' && mimeType === 'image/webp') {
    kind = 'sticker';
  }
  const allowed = limits.allowedMimeByKind[kind] ?? [];
  if (!allowed.includes(mimeType)) {
    return {
      ok: false,
      reason: `This file type (${mimeType}) cannot be sent via ${platform === 'WHATSAPP' ? 'WhatsApp' : platform === 'INSTAGRAM' ? 'Instagram' : 'Messenger'}. Supported: ${supportedSummary(platform, kind)}.`,
    };
  }
  const platformCap = limits.maxBytesByKind[kind];
  const maxBytes = Math.min(platformCap, operationalMaxBytes);
  if (maxBytes <= 0) {
    return { ok: false, reason: `Sending ${kind} attachments is not supported on this platform.` };
  }
  if (sizeBytes <= 0) return { ok: false, reason: 'The file is empty.' };
  if (sizeBytes > maxBytes) {
    return {
      ok: false,
      reason: `This ${kind} is ${(sizeBytes / MB).toFixed(1)}MB — the limit for ${kind}s via ${platform === 'WHATSAPP' ? 'WhatsApp' : platform === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} is ${formatMiB(maxBytes)}.`,
    };
  }
  return { ok: true, kind, mimeType, maxBytes };
}

export function formatMiB(bytes: number): string {
  if (bytes >= MB) return `${Math.round(bytes / MB)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

export function supportedSummary(platform: AttachmentPlatform, kind?: AttachmentKind): string {
  const limits = PLATFORM_ATTACHMENT_LIMITS[platform];
  const kinds: AttachmentKind[] = kind ? [kind] : ['image', 'video', 'audio', 'document', 'sticker'];
  const parts = kinds
    .filter((k) => (limits.allowedMimeByKind[k] ?? []).length > 0 && limits.maxBytesByKind[k] > 0)
    .map((k) => `${k} (${limits.allowedMimeByKind[k]!.map((m) => m.split('/')[1]).join(', ')})`);
  return parts.join('; ') || 'none';
}

/** `accept` attribute value for the platform file picker. */
export function attachmentAcceptAttribute(platform: AttachmentPlatform): string {
  const limits = PLATFORM_ATTACHMENT_LIMITS[platform];
  const mimes = new Set<string>();
  for (const list of Object.values(limits.allowedMimeByKind)) for (const mime of list) mimes.add(mime);
  // Extension hints help mobile pickers (some ignore mime-only accepts).
  const exts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.mov', '.3gp', '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.amr', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.zip']
    .filter((ext) => {
      const byExt: Record<string, string> = {
        '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
        '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.3gp': 'video/3gpp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
        '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.amr': 'audio/amr', '.pdf': 'application/pdf',
        '.doc': 'application/msword', '.xls': 'application/vnd.ms-excel', '.ppt': 'application/vnd.ms-powerpoint',
        '.txt': 'text/plain', '.csv': 'text/csv', '.zip': 'application/zip',
      };
      const mime = byExt[ext];
      return mime ? mimes.has(mime) : false;
    })
    .join(',');
  return [...mimes, exts].filter(Boolean).join(',');
}

/**
 * Whether a caption can ride on the media message itself. WhatsApp allows
 * captions on image/video/document; Messenger/Instagram attachment messages
 * carry no text, so a caption must be sent as its own text message.
 */
export function platformSupportsMediaCaption(platform: AttachmentPlatform, kind: AttachmentKind): boolean {
  return platform === 'WHATSAPP' && (kind === 'image' || kind === 'video' || kind === 'document');
}

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/3gpp': '3gp',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
  'text/plain': 'txt',
  'text/csv': 'csv',
};

export function extensionForMime(mimeType: string): string {
  return EXT_BY_MIME[mimeType] ?? 'bin';
}

/** Kinds the chat UI renders as native previews vs downloadable cards. */
export function attachmentKindOf(mimeType: string | null, type: string): AttachmentKind {
  const t = (type || '').toLowerCase();
  if (t === 'image' || t === 'sticker' || (mimeType?.startsWith('image/') ?? false)) return t === 'sticker' ? 'sticker' : 'image';
  if (t === 'video' || (mimeType?.startsWith('video/') ?? false)) return 'video';
  if (t === 'audio' || (mimeType?.startsWith('audio/') ?? false)) return 'audio';
  return 'document';
}
