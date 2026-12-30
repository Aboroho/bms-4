/**
 * External product-image discovery provider abstraction.
 *
 * The agent must find candidate images beyond the BMS media library, but
 * BMS must never scrape Google Images or depend on a deprecated image
 * search API. This module defines the provider contract and ships one
 * implementation against the Openverse API (keyless, licence-aware):
 * every candidate carries its source page URL, provider, creator
 * attribution, and the licence the source *reports* — always labelled
 * unverified, because a reported licence is not evidence of commercial
 * permission. Candidates are data only: BMS fetches nothing until the
 * administrator-approved media import (`upload_media_from_url`) runs the
 * existing SSRF-safe importer.
 */

export type ExternalImageCandidate = {
  url: string;
  sourcePageUrl: string | null;
  provider: string;
  title: string | null;
  creator: string | null;
  attribution: string | null;
  /** Licence string as reported by the provider, e.g. "CC BY 4.0". */
  license: string | null;
  /** Human label; always marks the licence unverified. */
  licenseLabel: string;
  licenseVerified: false;
  width: number | null;
  height: number | null;
};

export type ExternalImageSearchProvider = {
  name: string;
  search(query: string, limit: number): Promise<ExternalImageCandidate[]>;
};

const OPENVERSE_BASE = 'https://api.openverse.org/v1/images/';
const FETCH_TIMEOUT_MS = 8_000;

type OpenverseResult = {
  title?: string | null;
  url?: string | null;
  foreign_landing_url?: string | null;
  license?: string | null;
  license_version?: string | null;
  creator?: string | null;
  attribution?: string | null;
  width?: number | null;
  height?: number | null;
};

function licenseLabelOf(result: OpenverseResult): { license: string | null; label: string } {
  const raw = (result.license ?? '').trim();
  if (!raw) return { license: null, label: 'Licence unknown — unverified' };
  const version = (result.license_version ?? '').trim();
  const license = version ? `${raw.toUpperCase()} ${version}` : raw.toUpperCase();
  return { license, label: `${license} (provider-reported, unverified)` };
}

export const openverseImageSearchProvider: ExternalImageSearchProvider = {
  name: 'openverse',
  async search(query, limit) {
    const params = new URLSearchParams({ q: query, page_size: String(Math.min(Math.max(1, limit), 50)) });
    let response: Response;
    try {
      response = await fetch(`${OPENVERSE_BASE}?${params.toString()}`, {
        headers: { 'User-Agent': 'BMS-Agent-Image-Search/1.0', accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      // Discovery is best-effort: internal library results still serve the
      // request, and the tool response says external search was unavailable.
      return [];
    }
    if (!response.ok) return [];
    const payload = (await response.json().catch(() => null)) as { results?: OpenverseResult[] } | null;
    const results = Array.isArray(payload?.results) ? payload.results : [];
    const candidates: ExternalImageCandidate[] = [];
    for (const result of results) {
      const url = (result.url ?? '').trim();
      if (!url || !/^https?:\/\//i.test(url)) continue;
      const { license, label } = licenseLabelOf(result);
      candidates.push({
        url,
        sourcePageUrl: result.foreign_landing_url?.trim() || null,
        provider: 'openverse',
        title: result.title?.trim() || null,
        creator: result.creator?.trim() || null,
        attribution: result.attribution?.trim() || null,
        license,
        licenseLabel: label,
        licenseVerified: false,
        width: typeof result.width === 'number' ? result.width : null,
        height: typeof result.height === 'number' ? result.height : null,
      });
      if (candidates.length >= limit) break;
    }
    return candidates;
  },
};

/** Registered external providers, in priority order. */
export const externalImageSearchProviders: ExternalImageSearchProvider[] = [openverseImageSearchProvider];

export async function searchExternalProductImages(
  query: string,
  limit: number,
  providers: ExternalImageSearchProvider[] = externalImageSearchProviders,
): Promise<ExternalImageCandidate[]> {
  const candidates: ExternalImageCandidate[] = [];
  for (const provider of providers) {
    try {
      const found = await provider.search(query, limit - candidates.length);
      candidates.push(...found);
      if (candidates.length >= limit) break;
    } catch {
      // Providers degrade to no candidates; library results still serve.
    }
  }
  return candidates.slice(0, limit);
}
