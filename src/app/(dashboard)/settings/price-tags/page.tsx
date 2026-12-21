import { redirect } from 'next/navigation';

/** Price-tag settings moved into the unified printing workspace. */
export default function PriceTagSettingsRedirectPage() {
  redirect('/settings/printing?document=price-tag');
}
