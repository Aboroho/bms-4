import { PageHeader } from "@/components/shared/page-header";
import { CatalogSettings } from "@/features/catalog/components/catalog-settings";
import { getCatalogSettings } from "@/features/catalog/settings-queries";
import { requirePermission } from "@/lib/auth/session";

export default async function CatalogSettingsPage() {
  await requirePermission("catalog_settings.manage");
  const data = await getCatalogSettings();
  return <>
    <PageHeader eyebrow="Administration / Settings" title="Catalog settings" description="Manage product attributes and values, the category tree, and brands. Used catalog data is deactivated rather than deleted." />
    <CatalogSettings data={data} />
  </>;
}
