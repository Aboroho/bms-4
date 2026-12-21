import { redirect } from 'next/navigation';

/**
 * The invoice settings page is now one document inside the unified printing
 * workspace. The old route is kept so bookmarks and navigation keep working.
 */
export default function InvoiceSettingsRedirectPage() {
  redirect('/settings/printing?document=thermal-invoice');
}
