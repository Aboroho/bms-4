/** Builds the same URL-safe slug in the product form and catalogue service. */
export function slugifyProductTitle(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 160) || 'product'
  );
}
