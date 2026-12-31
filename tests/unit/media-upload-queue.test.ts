import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectFilesFromInput, createUploadQueue, folderUploadRoot, summarizeUpload } from '@/features/media/ui/components/media-upload-queue';

/**
 * Focused queue-behaviour tests (bugs D/E): per-file progress is
 * per-file, cancel hits only its own row, and retry re-uploads with the
 * ORIGINAL destination captured at enqueue time.
 */

type XHRSpy = {
  open: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  onloadend: (() => void) | null;
  responseText: string;
  status: number;
};

const xhrs: XHRSpy[] = [];

function makeFile(name: string, size = 100): File {
  return new File([new ArrayBuffer(size)], name, { type: 'text/plain' });
}

function respond(xhr: XHRSpy, ok: boolean): void {
  xhr.status = ok ? 200 : 400;
  xhr.responseText = ok
    ? JSON.stringify({ results: [{ filename: 'ok', ok: true, asset: { id: 'a1', url: '/media/ok' } }] })
    : JSON.stringify({ results: [{ filename: 'ok', ok: false, error: 'Too large.' }] });
  xhr.onload?.();
  xhr.onloadend?.();
}

beforeEach(() => {
  xhrs.length = 0;
  class FakeXHR {
    open = vi.fn();
    send = vi.fn();
    // A real XHR fires `onabort` when aborted; the fake must too, so a
    // cancelled upload's promise actually settles.
    abort = vi.fn(function (this: XHRSpy) { this.onabort?.(); });
    upload = { onprogress: null as XHRSpy['upload']['onprogress'] };
    onload: XHRSpy['onload'] = null;
    onerror: XHRSpy['onerror'] = null;
    onabort: XHRSpy['onabort'] = null;
    onloadend: XHRSpy['onloadend'] = null;
    responseText = '';
    status = 0;
    constructor() {
      xhrs.push(this);
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function bodyOf(xhr: XHRSpy): FormData {
  return (xhr.send as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as FormData;
}

describe('createUploadQueue', () => {
  it('uploads one request per file with per-file progress (never batch-aggregate)', async () => {
    const onUpdate = vi.fn();
    const queue = createUploadQueue({ concurrency: 2, onUpdate });
    queue.enqueue([{ file: makeFile('a.txt') }, { file: makeFile('b.txt') }], 'folder-1');
    await vi.waitFor(() => expect(xhrs).toHaveLength(2));
    // Each request carries exactly ONE file and the destination.
    for (const xhr of xhrs) {
      expect(bodyOf(xhr).getAll('file')).toHaveLength(1);
      expect(bodyOf(xhr).get('folderId')).toBe('folder-1');
    }
    // Progress on the first XHR only moves its own row.
    xhrs[0].upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
    const snapshot = queue.snapshot();
    const a = snapshot.find((i) => i.filename === 'a.txt');
    const b = snapshot.find((i) => i.filename === 'b.txt');
    expect(a!.progress).toBe(50);
    expect(b!.progress).toBe(0);
    respond(xhrs[0], true);
    respond(xhrs[1], true);
    await vi.waitFor(() => expect(queue.snapshot().every((i) => i.status === 'done')).toBe(true));
  });

  it('cancels only its own row and reports the rest done', async () => {
    const queue = createUploadQueue({ concurrency: 2 });
    queue.enqueue([{ file: makeFile('a.txt') }, { file: makeFile('b.txt') }], null);
    await vi.waitFor(() => expect(xhrs).toHaveLength(2));
    const target = queue.snapshot().find((i) => i.filename === 'a.txt')!;
    queue.cancel(target.key);
    expect(xhrs[0].abort).toHaveBeenCalled();
    respond(xhrs[1], true);
    await vi.waitFor(() => {
      const statuses = Object.fromEntries(queue.snapshot().map((i) => [i.filename, i.status]));
      expect(statuses).toEqual({ 'a.txt': 'cancelled', 'b.txt': 'done' });
    });
  });

  it('settles the batch when every queued item is cancelled before it starts', async () => {
    const onBatchComplete = vi.fn();
    const queue = createUploadQueue({ concurrency: 1, onBatchComplete });
    queue.enqueue([{ file: makeFile('a.txt') }, { file: makeFile('b.txt') }], null);
    // Cancel the first while it is uploading and the second while it is
    // still queued (concurrency 1) — the batch must still complete with
    // truthful cancelled counts, not hang forever.
    await vi.waitFor(() => expect(xhrs).toHaveLength(1));
    // Cancel the uploading row, then the still-queued row synchronously
    // (pump() cannot start it until the aborted upload settles).
    queue.cancel(queue.snapshot().find((i) => i.filename === 'a.txt')!.key);
    queue.cancel(queue.snapshot().find((i) => i.filename === 'b.txt')!.key);
    await vi.waitFor(() => expect(onBatchComplete).toHaveBeenCalledTimes(1));
    expect(onBatchComplete).toHaveBeenCalledWith(expect.objectContaining({ done: 0, failed: 0, cancelled: 2 }));
  });

  it('retries with the ORIGINAL destination even after the destination changed', async () => {
    const queue = createUploadQueue({ concurrency: 1 });
    queue.enqueue([{ file: makeFile('a.txt') }], 'folder-A');
    await vi.waitFor(() => expect(xhrs).toHaveLength(1));
    respond(xhrs[0], false); // fails
    await vi.waitFor(() => expect(queue.snapshot()[0].status).toBe('error'));
    // The user browses elsewhere; the queue's captured destination must
    // still be folder-A on retry.
    queue.retry(queue.snapshot()[0].key);
    await vi.waitFor(() => expect(xhrs).toHaveLength(2));
    expect(bodyOf(xhrs[1]).get('folderId')).toBe('folder-A');
    respond(xhrs[1], true);
    await vi.waitFor(() => expect(queue.snapshot()[0].status).toBe('done'));
  });

  it('reports batch completion once with truthful counts', async () => {
    const onBatchComplete = vi.fn();
    const queue = createUploadQueue({ concurrency: 2, onBatchComplete });
    queue.enqueue([{ file: makeFile('a.txt') }, { file: makeFile('b.txt') }], null);
    await vi.waitFor(() => expect(xhrs).toHaveLength(2));
    respond(xhrs[0], true);
    respond(xhrs[1], false);
    await vi.waitFor(() => expect(onBatchComplete).toHaveBeenCalledTimes(1));
    expect(onBatchComplete).toHaveBeenCalledWith(expect.objectContaining({ done: 1, failed: 1, cancelled: 0 }));
  });
});

describe('folder input + drop helpers', () => {
  it('collectFilesFromInput keeps the chosen root folder in the path', () => {
    const a = makeFile('beach.jpg');
    const b = makeFile('hotel.jpg');
    Object.defineProperty(a, 'webkitRelativePath', { value: 'Vacation/2024/beach.jpg' });
    Object.defineProperty(b, 'webkitRelativePath', { value: 'Vacation/2024/hotel.jpg' });
    const input = { [Symbol.iterator]: Array.prototype[Symbol.iterator], 0: a, 1: b, length: 2 } as unknown as FileList;
    const collected = collectFilesFromInput(input);
    expect(collected.map((c) => c.relativePath)).toEqual(['Vacation/2024/beach.jpg', 'Vacation/2024/hotel.jpg']);
  });

  it('folderUploadRoot finds the single dropped root folder name', () => {
    const files = [
      { file: makeFile('a.jpg'), relativePath: 'Trip/day1/a.jpg' },
      { file: makeFile('b.jpg'), relativePath: 'Trip/day1/b.jpg' },
    ];
    expect(folderUploadRoot(files)).toBe('Trip');
    expect(summarizeUpload(files).count).toBe(2);
    expect(summarizeUpload(files).totalBytes).toBe(200);
  });
});
