'use client';

import type { CommunicationPlatformKey } from '../../../shared';

/**
 * Small recognizable platform marks (Messenger blue bubble, Instagram
 * gradient glyph, WhatsApp green bubble) shared by the chat header and the
 * conversation list so identity reads identically everywhere. Inline SVG —
 * no asset downloads and no icon dependency. The SVG itself is decorative;
 * the adjacent text label carries the accessible name.
 */
export function PlatformIcon({
  platform,
  className = 'size-3.5',
}: {
  platform: CommunicationPlatformKey;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      aria-hidden="true"
      focusable="false"
      data-platform-icon={platform}
    >
      {platform === 'MESSENGER' ? (
        <>
          <path
            fill="#0084FF"
            d="M12 2C6.36 2 2 6.13 2 11.7c0 2.91 1.19 5.44 3.14 7.17.16.14.25.35.25.57l.05 1.9c.01.4.42.64.78.46l2.1-1.08c.17-.09.37-.1.56-.04 1 .26 2.03.39 3.12.39 5.64 0 10-4.13 10-9.37C22 6.13 17.64 2 12 2Z"
          />
          <path
            fill="#fff"
            d="M13.27 6.92c.31-.34.83-.1.78.36l-.55 3.32c-.04.24.15.45.4.45h2.46c.37 0 .57.44.32.71l-4.78 5.2c-.31.34-.83.11-.78-.35l.55-3.32c.04-.25-.15-.46-.4-.46H8.81c-.37 0-.57-.44-.32-.71l4.78-5.2Z"
          />
        </>
      ) : platform === 'INSTAGRAM' ? (
        <>
          <defs>
            <linearGradient id="bms-ig-gradient" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="#feda75" />
              <stop offset="35%" stopColor="#fa7e1e" />
              <stop offset="65%" stopColor="#d62976" />
              <stop offset="100%" stopColor="#962fbf" />
            </linearGradient>
          </defs>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="none" stroke="url(#bms-ig-gradient)" strokeWidth="2.2" />
          <circle cx="12" cy="12" r="4.2" fill="none" stroke="url(#bms-ig-gradient)" strokeWidth="2.2" />
          <circle cx="17.4" cy="6.6" r="1.4" fill="url(#bms-ig-gradient)" />
        </>
      ) : (
        <>
          <path
            fill="#25D366"
            d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22c5.46 0 9.9-4.45 9.9-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2Z"
          />
          <path
            fill="#fff"
            d="M17.47 13.86c-.28-.14-1.64-.81-1.89-.9-.25-.09-.43-.14-.62.14-.18.28-.71.9-.87 1.08-.16.19-.32.21-.6.07a7.66 7.66 0 0 1-3.77-3.29c-.28-.49.29-.46.82-1.53.09-.18.05-.34-.02-.48-.07-.14-.62-1.5-.85-2.05-.22-.53-.44-.46-.62-.47h-.53c-.18 0-.48.07-.73.34-.25.28-.96.94-.96 2.29s.99 2.66 1.12 2.84c.14.18 1.94 2.96 4.7 4.15.66.28 1.17.45 1.57.58.66.21 1.26.18 1.73.11.53-.08 1.64-.67 1.87-1.32.23-.65.23-1.2.16-1.32-.07-.12-.25-.19-.53-.33Z"
          />
        </>
      )}
    </svg>
  );
}
