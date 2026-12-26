'use server';

import { getSessionUser, getStoreContext } from '@/lib/auth/session';
import {
  searchForUser,
  type GlobalSearchAccess,
  type GlobalSearchResult,
} from '@/features/search/application/queries/search';

export type GlobalSearchActionResult =
  | { status: 'ok'; access: GlobalSearchAccess; result: GlobalSearchResult }
  | { status: 'forbidden' }
  | { status: 'unauthenticated' };

/**
 * Topbar global-search entry point.
 *
 * The caller is resolved server-side on every invocation and the search
 * runs through the same `searchForUser` derivation as the /search page, so
 * permissions and store scope are identical on both surfaces and are never
 * taken from the client. The dialog awaits this in place — it never
 * navigates — which is why searching no longer activates the app-wide
 * `NavigationProgress` indicator (that bar only reacts to anchor clicks and
 * route changes).
 */
export async function searchGlobalAction(query: string): Promise<GlobalSearchActionResult> {
  const user = await getSessionUser();
  if (!user) return { status: 'unauthenticated' };
  const context = await getStoreContext();
  const outcome = await searchForUser({ user, context, query });
  if (outcome.kind === 'forbidden') return { status: 'forbidden' };
  return { status: 'ok', access: outcome.access, result: outcome.result };
}
