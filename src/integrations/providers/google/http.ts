import { IntegrationProviderError } from '@/features/integrations/domain/errors';

/**
 * Minimal injectable HTTP layer for Google APIs. Adapters depend only on
 * this interface, so unit tests can script responses without network access
 * or real credentials; production uses `fetchGoogleHttp`.
 */

export type GoogleHttpRequest = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array | null;
};

export type GoogleHttpResponse = {
  status: number;
  bodyText: string;
  bodyBytes: Uint8Array;
};

export interface GoogleHttpClient {
  request(request: GoogleHttpRequest): Promise<GoogleHttpResponse>;
}

export const fetchGoogleHttp: GoogleHttpClient = {
  async request(request) {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body == null ? undefined : (request.body as unknown as BodyInit),
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      status: response.status,
      bodyText: new TextDecoder().decode(bytes),
      bodyBytes: bytes,
    };
  },
};

/** Pulls a safe, human-readable message out of a Google error payload. */
export function googleErrorDetails(bodyText: string): { message: string | null; code: string | null } {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: unknown; status?: unknown; code?: unknown } | string;
      error_description?: unknown;
    };
    if (typeof parsed.error === 'string') {
      return {
        message: typeof parsed.error_description === 'string' ? parsed.error_description : parsed.error,
        code: parsed.error,
      };
    }
    if (parsed.error && typeof parsed.error === 'object') {
      return {
        message: typeof parsed.error.message === 'string' ? parsed.error.message : null,
        code: typeof parsed.error.status === 'string' ? parsed.error.status : null,
      };
    }
  } catch {
    // Non-JSON body: fall through to the status-based message.
  }
  return { message: null, code: null };
}

function safeProviderMessage(status: number, bodyText: string): string {
  const { message } = googleErrorDetails(bodyText);
  const clean = message ? message.replace(/\s+/g, ' ').trim().slice(0, 200) : null;
  switch (status) {
    case 401:
      return clean ?? 'The connected Google account is no longer authorized.';
    case 403:
      return clean ?? 'Google refused the request — the connected account may lack permission for this operation.';
    case 404:
      return clean ?? 'The requested Google file or spreadsheet was not found.';
    case 429:
      return 'Google rate limited the request. Wait a moment and retry.';
    default:
      return clean ?? `Google request failed (HTTP ${status}).`;
  }
}

/**
 * Authenticated JSON client for Google APIs with one transparent
 * token-refresh retry on 401. Token access/refresh are injected callbacks,
 * so persistence stays in the BMS application layer.
 */
export class GoogleApiClient {
  constructor(
    private readonly http: GoogleHttpClient,
    private readonly tokens: {
      getAccessToken: () => Promise<string>;
      refreshAccessToken: () => Promise<string>;
    },
  ) {}

  private async send(request: GoogleHttpRequest, retryOn401: boolean, tokenOverride?: string): Promise<GoogleHttpResponse> {
    const accessToken = tokenOverride ?? (await this.tokens.getAccessToken());
    const response = await this.http.request({
      ...request,
      headers: {
        ...(request.body instanceof Uint8Array ? {} : { 'Content-Type': 'application/json' }),
        ...(request.headers ?? {}),
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (response.status === 401 && retryOn401) {
      // Retry with the token the refresh returned — never re-read a
      // possibly-stale cached token.
      const refreshed = await this.tokens.refreshAccessToken();
      return this.send(request, false, refreshed);
    }
    return response;
  }

  /** Performs a request and parses JSON, normalizing failures to IntegrationProviderError. */
  async requestJson<T>(request: GoogleHttpRequest): Promise<T> {
    const response = await this.send(request, true);
    if (response.status < 200 || response.status >= 300) {
      const { code } = googleErrorDetails(response.bodyText);
      throw new IntegrationProviderError(safeProviderMessage(response.status, response.bodyText), response.status, code);
    }
    if (!response.bodyText) return undefined as T;
    try {
      return JSON.parse(response.bodyText) as T;
    } catch {
      throw new IntegrationProviderError('Google returned an unreadable response.', response.status);
    }
  }

  /** Performs a request and returns raw bytes (downloads). */
  async requestBytes(request: GoogleHttpRequest): Promise<Uint8Array> {
    const response = await this.send(request, true);
    if (response.status < 200 || response.status >= 300) {
      const { code } = googleErrorDetails(response.bodyText);
      throw new IntegrationProviderError(safeProviderMessage(response.status, response.bodyText), response.status, code);
    }
    return response.bodyBytes;
  }
}
