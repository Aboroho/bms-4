'use client';

import type { MediaAssetDto } from '../../application/context';

/**
 * Per-file upload queue shared by the media manager and the picker.
 *
 * Design invariants (the previous single-XHR batch helper violated them):
 *  - ONE request per file, so progress, cancellation and errors are
 *    truthful per row instead of an aggregate applied to every row.
 *  - Bounded concurrency: at most `concurrency` uploads run at once; the
 *    rest stay queued and start automatically as slots free up.
 *  - Every item remembers its ORIGINAL destination (folder id + relative
 *    path) captured at enqueue time, so retry-after-failure re-uploads to
 *    where the user dropped it — even if they browsed elsewhere since.
 *  - Each item owns its XHR; cancelling one row never cancels its
 *    neighbours, and there is no shared AbortController to overwrite.
 *  - Batches are tracked so the queue can report per-batch completion and
 *    the UI can reload a listing once per batch instead of per file.
 */

export type QueueFileInput = { file: File; relativePath?: string };

export type QueueItemStatus = 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';

export type QueueItem = {
  key: string;
  batchId: string;
  filename: string;
  /** Sanitized-relative path within the dropped/uploaded folder ('' = root of the batch). */
  relativePath: string;
  sizeBytes: number;
  /** Destination captured at enqueue time — retry always uses this. */
  folderId: string | null;
  progress: number;
  status: QueueItemStatus;
  error?: string;
  asset?: MediaAssetDto;
};

export type UploadQueueOptions = {
  concurrency?: number;
  onUpdate?: (items: QueueItem[]) => void;
  /** Fired once per batch when every item reached a terminal state. */
  onBatchComplete?: (batch: { batchId: string; done: number; failed: number; cancelled: number }) => void;
};

type InternalItem = QueueItem & { xhr?: XMLHttpRequest };

type UploadResponse = {
  results?: Array<{ filename: string; ok: true; asset: MediaAssetDto } | { filename: string; ok: false; error: string }>;
  error?: string;
};

function uploadOneFile(
  file: File,
  folderId: string | null,
  relativePath: string,
  onProgress: (percent: number) => void,
): { promise: Promise<{ ok: boolean; asset?: MediaAssetDto; error?: string }>; xhr: XMLHttpRequest } {
  const xhr = new XMLHttpRequest();
  const body = new FormData();
  body.append('file', file);
  if (folderId) body.append('folderId', folderId);
  if (relativePath) body.append('folderPath', relativePath.split('/').slice(0, -1).join('/'));
  const promise = new Promise<{ ok: boolean; asset?: MediaAssetDto; error?: string }>((resolve) => {
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      let payload: UploadResponse = {};
      try {
        payload = JSON.parse(xhr.responseText) as UploadResponse;
      } catch {
        /* fall through */
      }
      if (xhr.status >= 200 && xhr.status < 300 && payload.results?.length) {
        const result = payload.results[0];
        if (result.ok) resolve({ ok: true, asset: result.asset });
        else resolve({ ok: false, error: result.error });
      } else {
        resolve({ ok: false, error: payload.error ?? 'Upload failed.' });
      }
    };
    xhr.onerror = () => resolve({ ok: false, error: 'Network error — check the connection and retry.' });
    xhr.onabort = () => resolve({ ok: false, error: 'Upload cancelled.' });
    xhr.open('POST', '/api/media/upload');
    xhr.send(body);
  });
  return { promise, xhr };
}

export function createUploadQueue(options: UploadQueueOptions = {}) {
  const concurrency = options.concurrency ?? 3;
  const items = new Map<string, InternalItem>();
  let keyCounter = 0;
  let activeCount = 0;

  const snapshot = (): QueueItem[] =>
    Array.from(items.values()).map((item) => {
      const rest = { ...item } as Omit<InternalItem, 'xhr'>;
      delete (rest as { xhr?: XMLHttpRequest }).xhr;
      return rest;
    });
  const notify = () => options.onUpdate?.(snapshot());

  function pump(): void {
    for (const item of items.values()) {
      if (activeCount >= concurrency) break;
      if (item.status !== 'queued') continue;
      item.status = 'uploading';
      item.progress = 0;
      activeCount += 1;
      const input = pendingInputs.get(item.key);
      if (!input) {
        item.status = 'error';
        item.error = 'The file is no longer available.';
        activeCount -= 1;
        countTerminal(item);
        notify();
        settleBatch(item.batchId);
        continue;
      }
      const { promise, xhr } = uploadOneFile(input.file, item.folderId, item.relativePath, (percent) => {
        item.progress = percent;
        notify();
      });
      item.xhr = xhr;
      notify();
      void promise.then((result) => {
        activeCount -= 1;
        item.xhr = undefined;
        // Count the terminal state at the SINGLE settlement point so batch
        // completion counts are always truthful (cancel, error and done
        // all funnel through here).
        if (item.status === 'cancelled') {
          countTerminal(item);
          notify();
          settleBatch(item.batchId);
          pump();
          return;
        }
        if (result.ok && result.asset) {
          item.status = 'done';
          item.progress = 100;
          item.asset = result.asset;
          item.error = undefined;
        } else {
          item.status = 'error';
          item.error = result.error ?? 'Upload failed.';
        }
        countTerminal(item);
        notify();
        pump();
        settleBatch(item.batchId);
      });
    }
  }

  const batchCounts = new Map<string, { total: number; settled: number; done: number; failed: number; cancelled: number }>();

  function settleBatch(batchId: string): void {
    const batch = batchCounts.get(batchId);
    if (!batch) return;
    batch.settled += 1;
    if (batch.settled < batch.total) return;
    batchCounts.delete(batchId);
    options.onBatchComplete?.({
      batchId,
      done: batch.done,
      failed: batch.failed,
      cancelled: batch.cancelled,
    });
  }

  function countTerminal(item: InternalItem): void {
    const batch = batchCounts.get(item.batchId);
    if (!batch) return;
    if (item.status === 'done') batch.done += 1;
    else if (item.status === 'cancelled') batch.cancelled += 1;
    else if (item.status === 'error') batch.failed += 1;
  }

  const pendingInputs = new Map<string, QueueFileInput>();

  return {
    /** Adds a batch of files and starts pumping. Returns the batch id. */
    enqueue(files: QueueFileInput[], folderId: string | null): string {
      const batchId = `batch-${Date.now()}-${++keyCounter}`;
      const stamp = Date.now();
      const added: InternalItem[] = files.map((input) => {
        const key = `q-${stamp}-${++keyCounter}`;
        pendingInputs.set(key, input);
        const item: InternalItem = {
          key,
          batchId,
          filename: input.file.name,
          relativePath: input.relativePath ?? '',
          sizeBytes: input.file.size,
          folderId,
          progress: 0,
          status: 'queued',
        };
        items.set(key, item);
        return item;
      });
      batchCounts.set(batchId, { total: added.length, settled: 0, done: 0, failed: 0, cancelled: 0 });
      notify();
      pump();
      return batchId;
    },

    /** Cancels one item (aborting its own XHR if it is uploading). */
    cancel(key: string): void {
      const item = items.get(key);
      if (!item) return;
      if (item.status === 'uploading') {
        item.status = 'cancelled';
        item.xhr?.abort();
      } else if (item.status === 'queued') {
        item.status = 'cancelled';
        // A queued item has no XHR promise that will settle later: count it
        // and settle its batch right here, exactly like pump()'s
        // missing-input branch, so "cancel everything before it starts"
        // still reports a batch completion with truthful counts.
        countTerminal(item);
        notify();
        pump();
        settleBatch(item.batchId);
        return;
      } else {
        return;
      }
      // For an UPLOADING item the terminal counting happens when the XHR
      // promise settles; no count here.
      notify();
      pump();
    },

    /** Cancels every non-terminal item of a batch. */
    cancelBatch(batchId: string): void {
      for (const item of items.values()) {
        if (item.batchId === batchId && (item.status === 'queued' || item.status === 'uploading')) {
          this.cancel(item.key);
        }
      }
    },

    /**
     * Retries a failed item against its ORIGINAL destination (captured at
     * enqueue time), without re-uploading anything that succeeded.
     */
    retry(key: string): void {
      const item = items.get(key);
      if (!item || item.status !== 'error') return;
      const input = pendingInputs.get(key);
      if (!input) {
        item.error = 'The file is no longer available — add it again.';
        notify();
        return;
      }
      item.status = 'queued';
      item.progress = 0;
      item.error = undefined;
      notify();
      pump();
    },

    /** Retries every failed item of a batch. */
    retryBatch(batchId: string): void {
      for (const item of items.values()) {
        if (item.batchId === batchId && item.status === 'error') this.retry(item.key);
      }
    },

    /** Removes one terminal row (its File reference goes with it). */
    dismiss(key: string): void {
      const item = items.get(key);
      if (!item) return;
      if (item.status === 'uploading' || item.status === 'queued') this.cancel(key);
      items.delete(key);
      pendingInputs.delete(key);
      notify();
    },

    /** Removes every terminal (done/error/cancelled) row. */
    clearFinished(): void {
      for (const item of Array.from(items.values())) {
        if (item.status !== 'uploading' && item.status !== 'queued') {
          items.delete(item.key);
          pendingInputs.delete(item.key);
        }
      }
      notify();
    },

    /** Live view for re-render sync. */
    snapshot,

    get size(): number {
      return items.size;
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;

// ---------------------------------------------------------------------------
// External drop + folder-input collection (recursive, pre-flight)
// ---------------------------------------------------------------------------

export type DroppedFile = { file: File; relativePath: string };

export type CollectedDrop = {
  /** True when the drag payload carries our internal media-manager marker. */
  internal: boolean;
  files: DroppedFile[];
  /** Empty directories found while walking the dropped tree. */
  emptyDirectories: string[];
  unsupportedCount: number;
};

type FileSystemEntryLike = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, failure?: (error: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: FileSystemEntryLike[]) => void, failure?: (error: unknown) => void) => void;
  };
};

/**
 * Collects files from a drop event recursively via the DataTransferItem
 * entry API, preserving relative paths ("photos/beach/a.jpg"). Flat file
 * drops and browsers without the entry API fall back to `dt.files`.
 * Internal drags (library rows carrying our marker) are reported so the
 * manager can treat them as moves instead of uploads.
 */
export async function collectFilesFromDataTransfer(dataTransfer: DataTransfer): Promise<CollectedDrop> {
  const internal = dataTransfer.types.includes('application/x-bms-media');
  const unsupportedCount = 0;
  const items = Array.from(dataTransfer.items ?? []);
  const entries: FileSystemEntryLike[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    // webkitGetAsEntry is the only way to reach nested directories.
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntryLike | null }).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) {
    const files = Array.from(dataTransfer.files ?? []).map((file) => ({ file, relativePath: '' }));
    return { internal, files, emptyDirectories: [], unsupportedCount };
  }
  const files: DroppedFile[] = [];
  const emptyDirectories: string[] = [];
  const readEntry = async (entry: FileSystemEntryLike, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => {
        entry.file?.((f) => resolve(f), () => resolve(null));
      });
      if (file) files.push({ file, relativePath: prefix });
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader?.();
      if (!reader) return;
      const children = await new Promise<FileSystemEntryLike[]>((resolve) => {
        const acc: FileSystemEntryLike[] = [];
        // readEntries must be called repeatedly until it returns [].
        const step = (batch: FileSystemEntryLike[]) => {
          if (batch.length === 0) resolve(acc);
          else {
            acc.push(...batch);
            reader.readEntries(step, () => resolve(acc));
          }
        };
        reader.readEntries(step, () => resolve(acc));
      });
      if (children.length === 0) emptyDirectories.push(`${prefix}`);
      for (const child of children) {
        await readEntry(child, prefix ? `${prefix}/${child.name}` : child.name);
      }
    }
  };
  for (const entry of entries) {
    await readEntry(entry, entry.name);
  }
  return { internal, files, emptyDirectories, unsupportedCount };
}

/** Collects a folder-picker selection (webkitdirectory input) with paths. */
export function collectFilesFromInput(fileList: FileList | null): DroppedFile[] {
  if (!fileList) return [];
  // webkitRelativePath keeps the chosen root's name ("Vacation/beach.jpg");
  // the upload therefore lands beneath a folder of that name in the
  // destination — the same rule external folder drops follow.
  return Array.from(fileList).map((file) => ({
    file,
    relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? '',
  }));
}

/** Pre-flight summary shown before a folder upload starts. */
export function summarizeUpload(files: DroppedFile[]): { count: number; totalBytes: number; topFolders: string[] } {
  let totalBytes = 0;
  const folders = new Set<string>();
  for (const { file, relativePath } of files) {
    totalBytes += file.size;
    const top = relativePath.split('/')[0];
    if (relativePath.includes('/')) folders.add(top);
  }
  return { count: files.length, totalBytes, topFolders: Array.from(folders).slice(0, 8) };
}

/**
 * The root segment of a folder upload becomes a real folder beneath the
 * destination ("dropped folder keeps its name beneath it"): computes the
 * shared root name for a flat list of relative paths.
 */
export function folderUploadRoot(files: DroppedFile[]): string {
  const roots = new Set<string>();
  for (const { relativePath } of files) {
    if (relativePath.includes('/')) roots.add(relativePath.split('/')[0]);
  }
  if (files.length === 1 && files[0].relativePath && !files[0].relativePath.includes('/')) {
    return files[0].relativePath.split('/')[0];
  }
  return roots.size === 1 ? roots.values().next().value ?? '' : '';
}
