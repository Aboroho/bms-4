'use client';

import * as React from 'react';

import { cn } from '@/lib/utils';
import { brandingImageSrc, brandingInitials, type DashboardBranding } from '@/lib/branding';

/**
 * The configured business mark, rendered with `object-contain` so a
 * horizontal logo is never cropped or distorted into a square.
 *
 * - `full` shows the configured logo (expanded sidebar, sign-in panel).
 * - `compact` prefers the optional square icon (collapsed sidebar, mobile
 *   header), falling back to the full logo, then to a neutral monogram
 *   generated from the configured business name.
 *
 * A missing or failed image swaps to the monogram instead of a broken
 * frame, so navigation survives a bad configured URL. Uploaded files are
 * requested through the public branding endpoint so the mark also works
 * before authentication (sign-in screen, favicon).
 */
export function BrandMark({
  branding,
  variant = 'compact',
  imgClassName,
  monogramClassName,
}: {
  branding: DashboardBranding;
  variant?: 'full' | 'compact';
  /** Sizing for the `<img>` box (the glyphs themselves are contained). */
  imgClassName?: string;
  /** Sizing/colours for the monogram fallback tile. */
  monogramClassName?: string;
}) {
  const useIcon = variant === 'compact' && branding.iconUrl.length > 0;
  const source = useIcon ? branding.iconUrl : branding.logoUrl;
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
  }, [source]);

  if (source && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={brandingImageSrc(source, useIcon ? 'icon' : 'logo')}
        alt=""
        onError={() => setFailed(true)}
        className={cn('object-contain', imgClassName)}
      />
    );
  }

  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-xl bg-sidebar-primary font-bold text-sidebar-primary-foreground shadow-sm shadow-sidebar-primary/20',
        monogramClassName,
      )}
    >
      {brandingInitials(branding)}
    </span>
  );
}
