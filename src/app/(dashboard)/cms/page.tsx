import { redirect } from 'next/navigation';

/**
 * Obsolete route.
 *
 * `/cms` was one of two duplicate Ecommerce site-management dashboards. Site
 * management is consolidated into a single site directory at `/ecommerce`, from
 * which each site opens its own dashboard in a new tab.
 */
export default function CmsIndexRedirect() {
  redirect('/ecommerce');
}
