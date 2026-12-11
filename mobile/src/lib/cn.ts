/**
 * Class-name joiner (clsx/tailwind-merge subset) for NativeWind components.
 * Falsy values are dropped; conflicts are resolved last-wins, which matches
 * how the components below compose variants.
 */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
