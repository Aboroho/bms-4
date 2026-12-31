/**
 * Query-parameter helpers shared by the URL-persistent tab implementations.
 *
 * Pure functions with no framework imports, so the same semantics apply in
 * client components (the tab hook, the printing workspace) and in Server
 * Components that build tab hrefs (inventory, product list, admin stores,
 * the ecommerce site pages). Everything works on `URLSearchParams` — URLs are
 * never assembled by concatenating strings.
 */

/** The shape Next.js hands to a Server Component's `searchParams` prop. */
export type SearchParamsRecord = Record<string, string | string[] | undefined>;

/**
 * Converts a Next.js `searchParams` record into `URLSearchParams`, keeping
 * array values as repeated keys in their original order.
 */
export function searchParamsRecordToURLSearchParams(record: SearchParamsRecord): URLSearchParams {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) if (typeof entry === 'string') search.append(key, entry);
    } else {
      search.set(key, value);
    }
  }
  return search;
}

/**
 * Returns a COPY of `search` with `key` set to `value`, or with `key` removed
 * when `value` is null. `URLSearchParams.set` also removes any duplicate
 * occurrences of the key, so a repeated tab parameter can never accumulate.
 * The input is never mutated.
 */
export function setQueryParam(search: URLSearchParams, key: string, value: string | null): URLSearchParams {
  const next = new URLSearchParams(search);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}

/**
 * Joins a pathname and a query into a URL, omitting the `?` entirely when the
 * query is empty (so `/products` never becomes `/products?`).
 */
export function urlWithQuery(pathname: string, search: URLSearchParams): string {
  const query = search.toString();
  return query ? `${pathname}?${query}` : pathname;
}
