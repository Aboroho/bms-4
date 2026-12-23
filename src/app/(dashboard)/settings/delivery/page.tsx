import { redirect } from 'next/navigation';

/** Delivery charges moved under the Orders navigation group. */
export default function DeliverySettingsRedirectPage() {
  redirect('/order/delivery_charge');
}
