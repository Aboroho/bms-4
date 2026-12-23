import { redirect } from 'next/navigation';

type PageContext = { params: Promise<{ storeId: string }> };

/** The delivery-charge editor moved under the Orders navigation group. */
export default async function StoreDeliverySettingsRedirectPage({ params }: PageContext) {
  const { storeId } = await params;
  redirect(`/order/delivery_charge/${storeId}`);
}
