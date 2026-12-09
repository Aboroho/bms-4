'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

/**
 * Lateral navigation between sibling pages in a section.
 *
 * Settings and Administration are each a handful of pages deep. Without this,
 * the only way between them is back out to the sidebar — which loses the
 * user's place. This keeps the section's pages one click apart.
 */
export function SectionTabs({
  items,
  label,
}: {
  items: { href: string; label: string }[];
  label: string;
}) {
  const pathname = usePathname();
  return (
    <nav aria-label={label} className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
      <div className="flex gap-1 rounded-lg bg-muted/60 p-1">
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'shrink-0 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:bg-card/60 hover:text-foreground',
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
