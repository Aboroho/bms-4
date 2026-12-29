import type { MediaAssetDto } from '../../application/context';

export type UploadProgressItem = {
  key: string;
  filename: string;
  progress: number;
  status: 'uploading' | 'done' | 'error';
  error?: string;
  asset?: MediaAssetDto;
  /** Destination folder captured at enqueue time (retry keeps it). */
  folderId?: string | null;
};

type UploadResponse = {
  results?: Array<
    | { filename: string; ok: true; asset: MediaAssetDto }
    | { filename: string; ok: false; error: string }
  >;
  error?: string;
};

/**
 * Uploads files to the media library endpoint with XHR progress. The library
 * is the only upload path in the app now — pickers and the manager share
 * this helper, and the server enforces size/type limits authoritatively.
 */
export function uploadMediaFiles(
  files: File[],
  folderId: string | null,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<Array<{ filename: string; ok: boolean; asset?: MediaAssetDto; error?: string }>> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    const body = new FormData();
    for (const file of files) body.append('file', file);
    if (folderId) body.append('folderId', folderId);
    const onAbort = () => xhr.abort();
    if (signal) {
      if (signal.aborted) {
        resolve(files.map((f) => ({ filename: f.name, ok: false, error: 'Upload cancelled.' })));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      let payload: UploadResponse = {};
      try {
        payload = JSON.parse(xhr.responseText) as UploadResponse;
      } catch {
        /* fall through */
      }
      if (xhr.status >= 200 && xhr.status < 300 && payload.results) {
        resolve(payload.results.map((r) => (r.ok ? { filename: r.filename, ok: true, asset: r.asset } : { filename: r.filename, ok: false, error: r.error })));
      } else {
        const message = payload.error ?? 'Upload failed.';
        resolve(files.map((f) => ({ filename: f.name, ok: false, error: message })));
      }
    };
    xhr.onerror = () =>
      resolve(
        files.map((f) => ({
          filename: f.name,
          ok: false,
          error: signal?.aborted ? 'Upload cancelled.' : 'Network error — check the connection and retry.',
        })),
      );
    xhr.onabort = () => resolve(files.map((f) => ({ filename: f.name, ok: false, error: 'Upload cancelled.' })));
    xhr.onloadend = () => signal?.removeEventListener('abort', onAbort);
    xhr.open('POST', '/api/media/upload');
    xhr.send(body);
  });
}

/**
 * Legacy-shaped helper kept for existing callers: uploads images and returns
 * their canonical media URLs. New code should use the picker/manager.
 */
export async function uploadImagesToMedia(files: FileList | File[] | null, folderId: string | null = null): Promise<string[]> {
  if (!files || files.length === 0) return [];
  const results = await uploadMediaFiles(Array.from(files as ArrayLike<File>), folderId);
  return results.filter((r) => r.ok && r.asset).map((r) => r.asset!.url);
}
