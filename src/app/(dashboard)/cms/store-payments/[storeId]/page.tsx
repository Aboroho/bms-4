import { redirect } from 'next/navigation';

/** Obsolete route — store payment settings moved into the Ecommerce site route group. */
export default async function CmsStorePaymentsRedirect({ params }: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await params;
  redirect(`/ecommerce/site/store-payments/${encodeURIComponent(storeId)}`);
}
