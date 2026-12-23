import { redirect } from 'next/navigation';

/** Catalogue settings moved under the Catalog navigation group. */
export default function CatalogueSettingsRedirectPage() {
  redirect('/catalogue/setting');
}
