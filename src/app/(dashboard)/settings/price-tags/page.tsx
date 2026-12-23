import { redirect } from 'next/navigation';

/** Price-tag settings moved under the Catalog navigation group. */
export default function PriceTagSettingsRedirectPage() {
  redirect('/catalogue/price-tags/setting');
}
