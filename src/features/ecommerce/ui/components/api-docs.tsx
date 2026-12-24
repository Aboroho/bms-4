'use client';

import { EcommerceApiUserDocs } from '@/features/ecommerce/ui/docs/api-user-docs';

/**
 * Backwards-compatible wrapper around the canonical API consumer reference.
 *
 * The reference itself lives in `ui/docs/api-user-docs.tsx` and is generated
 * from the route contract. This component used to render the OpenAPI document
 * inline alongside hand-written guidance that mixed consumer and administrator
 * concerns and contained claims that no longer matched the implementation. That
 * document is gone: consumer documentation is `EcommerceApiUserDocs`, and staff
 * documentation is `EcommerceApiManagerDocs`. They are separate products.
 */
export function EcommerceApiDocs({ backHref = '/ecommerce', openApiUrl = '/api/ecommerce/v1/openapi.json' }: { backHref?: string; openApiUrl?: string }) {
  return <EcommerceApiUserDocs backHref={backHref} openApiUrl={openApiUrl} />;
}
