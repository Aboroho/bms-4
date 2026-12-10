import { PageSkeleton } from '@/components/shared/page-skeleton';

/**
 * Shown while a dashboard route is streaming in.
 *
 * Without this, Next keeps the previous page on screen during a server render,
 * so a slow list looks like a dead click. A skeleton in the right shape tells
 * the eye both that something is happening and where to look when it lands.
 */
export default function DashboardLoading() {
  return <PageSkeleton />;
}
