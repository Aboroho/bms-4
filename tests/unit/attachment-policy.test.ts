import { describe, expect, it } from 'vitest';
import {
  attachmentAcceptAttribute,
  sniffAttachment,
  validateAttachmentForPlatform,
} from '@/features/communications/domain/attachment-policy';

/*
 * Attachment sniffing + per-platform validation. The browser-declared MIME
 * is never trusted — these tests pin magic-byte detection, executable/markup
 * rejection, and each platform’s format/size rules ahead of any upload code.
 */

function bytes(...parts: Array<number[] | string>): Uint8Array {
  const out: number[] = [];
  for (const part of parts) {
    if (typeof part === 'string') for (const ch of part) out.push(ch.charCodeAt(0));
    else out.push(...part);
  }
  return new Uint8Array(out);
}

const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 0]);
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0], [0, 16], 'JFIF');
const GIF = bytes('GIF89a', [1, 0, 1, 0]);
const WEBP = bytes('RIFF', [0, 0, 0, 0], 'WEBP');
const WAV = bytes('RIFF', [0, 0, 0, 0], 'WAVE');
const MP4 = bytes([0, 0, 0, 24], 'ftyp', 'isom');
const MOV = bytes([0, 0, 0, 24], 'ftyp', 'qt  ');
const THREE_GP = bytes([0, 0, 0, 24], 'ftyp', '3gp4');
const M4A = bytes([0, 0, 0, 24], 'ftyp', 'M4A ');
const MP3_ID3 = bytes('ID3', [3, 0, 0, 0]);
const MP3_FRAME = bytes([0xff, 0xfb, 0x90, 0]);
const OGG = bytes('OggS', [0, 2, 0, 0]);
const AMR = bytes('#!AMR\n', [0x3c]);
const PDF = bytes('%PDF-1.7\n', [1, 2, 3]);
const ZIP = bytes([0x50, 0x4b, 0x03, 0x04, 0x14, 0]);
const OLE = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], [0, 0]);

describe('sniffAttachment — magic bytes decide, never the declared type', () => {
  it('identifies images and stickers', () => {
    expect(sniffAttachment(PNG)).toEqual({ mimeType: 'image/png', kind: 'image' });
    expect(sniffAttachment(JPEG)).toEqual({ mimeType: 'image/jpeg', kind: 'image' });
    expect(sniffAttachment(GIF)).toEqual({ mimeType: 'image/gif', kind: 'image' });
    expect(sniffAttachment(WEBP)).toEqual({ mimeType: 'image/webp', kind: 'image' });
  });

  it('identifies video brands distinctly', () => {
    expect(sniffAttachment(MP4)).toEqual({ mimeType: 'video/mp4', kind: 'video' });
    expect(sniffAttachment(MOV)).toEqual({ mimeType: 'video/quicktime', kind: 'video' });
    expect(sniffAttachment(THREE_GP)).toEqual({ mimeType: 'video/3gpp', kind: 'video' });
  });

  it('identifies audio containers', () => {
    expect(sniffAttachment(MP3_ID3)).toEqual({ mimeType: 'audio/mpeg', kind: 'audio' });
    expect(sniffAttachment(MP3_FRAME)).toEqual({ mimeType: 'audio/mpeg', kind: 'audio' });
    expect(sniffAttachment(OGG)).toEqual({ mimeType: 'audio/ogg', kind: 'audio' });
    expect(sniffAttachment(AMR)).toEqual({ mimeType: 'audio/amr', kind: 'audio' });
    expect(sniffAttachment(WAV)).toEqual({ mimeType: 'audio/wav', kind: 'audio' });
    expect(sniffAttachment(M4A)).toEqual({ mimeType: 'audio/mp4', kind: 'audio' });
  });

  it('classifies ZIP/OLE Office by extension only', () => {
    expect(sniffAttachment(PDF)).toEqual({ mimeType: 'application/pdf', kind: 'document' });
    expect(sniffAttachment(ZIP, 'report.docx')).toEqual({
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      kind: 'document',
    });
    expect(sniffAttachment(ZIP, 'archive.zip')?.mimeType).toBe('application/zip');
    expect(sniffAttachment(ZIP, 'payload.exe')).toBeNull();
    expect(sniffAttachment(OLE, 'sheet.xls')?.mimeType).toBe('application/vnd.ms-excel');
    expect(sniffAttachment(OLE, 'notes.txt')).toBeNull();
  });

  it('accepts plain text documents, rejects binary-in-disguise', () => {
    expect(sniffAttachment(bytes('hello world\n'), 'note.txt')).toEqual({ mimeType: 'text/plain', kind: 'document' });
    expect(sniffAttachment(bytes('a,b\n1,2\n'), 'data.csv')?.mimeType).toBe('text/csv');
    expect(sniffAttachment(bytes([0x68, 0x00, 0x69], 'x'), 'note.txt')).toBeNull();
  });

  it('rejects executables, markup, scripts and junk', () => {
    expect(sniffAttachment(new Uint8Array(0))).toBeNull();
    expect(sniffAttachment(bytes([0x4d, 0x5a, 0x90, 0], 'MZ…'))).toBeNull(); // PE executable
    expect(sniffAttachment(bytes('<svg xmlns="x"></svg>'))).toBeNull();
    expect(sniffAttachment(bytes('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniffAttachment(bytes([0x7f], 'ELF', [2, 1, 0]))).toBeNull();
    expect(sniffAttachment(bytes([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
  });
});

describe('validateAttachmentForPlatform — per-platform format & size rules', () => {
  const MB = 1024 * 1024;

  it('WhatsApp: jpeg/png images up to 5MB, webp only as ≤500KB stickers', () => {
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'image/png', kind: 'image' }, 4 * MB).ok).toBe(true);
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'image/png', kind: 'image' }, 6 * MB).ok).toBe(false);
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'image/gif', kind: 'image' }, 1000).ok).toBe(false);
    const sticker = validateAttachmentForPlatform('WHATSAPP', { mimeType: 'image/webp', kind: 'image' }, 400 * 1024);
    expect(sticker).toMatchObject({ ok: true, kind: 'sticker' });
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'image/webp', kind: 'image' }, 600 * 1024).ok).toBe(false);
  });

  it('WhatsApp: video ≤16MB, audio ≤16MB, documents under the BMS cap', () => {
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'video/mp4', kind: 'video' }, 15 * MB).ok).toBe(true);
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'video/mp4', kind: 'video' }, 17 * MB).ok).toBe(false);
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'audio/ogg', kind: 'audio' }, 15 * MB).ok).toBe(true);
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'application/pdf', kind: 'document' }, 24 * MB).ok).toBe(true);
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'application/pdf', kind: 'document' }, 26 * MB).ok).toBe(false);
  });

  it('Messenger: gif/quicktime/wav/zip allowed; Instagram rejects gif', () => {
    expect(validateAttachmentForPlatform('MESSENGER', { mimeType: 'image/gif', kind: 'image' }, 3 * MB).ok).toBe(true);
    expect(validateAttachmentForPlatform('INSTAGRAM', { mimeType: 'image/gif', kind: 'image' }, 3 * MB).ok).toBe(false);
    expect(validateAttachmentForPlatform('MESSENGER', { mimeType: 'video/quicktime', kind: 'video' }, 20 * MB).ok).toBe(true);
    expect(validateAttachmentForPlatform('MESSENGER', { mimeType: 'application/zip', kind: 'document' }, 20 * MB).ok).toBe(true);
    expect(validateAttachmentForPlatform('WHATSAPP', { mimeType: 'application/zip', kind: 'document' }, 1000).ok).toBe(false);
  });

  it('rejects empty files and unsupported kinds per platform', () => {
    expect(validateAttachmentForPlatform('MESSENGER', { mimeType: 'image/png', kind: 'image' }, 0).ok).toBe(false);
    expect(validateAttachmentForPlatform('MESSENGER', { mimeType: 'image/webp', kind: 'image' }, 1000).ok).toBe(false);
  });
});

describe('attachmentAcceptAttribute', () => {
  it('offers platform-appropriate types only', () => {
    const whatsapp = attachmentAcceptAttribute('WHATSAPP');
    expect(whatsapp).toContain('image/jpeg');
    expect(whatsapp).toContain('.webp');
    expect(whatsapp).not.toContain('image/gif');
    const messenger = attachmentAcceptAttribute('MESSENGER');
    expect(messenger).toContain('image/gif');
    expect(messenger).toContain('.zip');
  });
});
