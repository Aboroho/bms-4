import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { can } from '@/lib/auth/authorize';
import { requireUser } from '@/lib/auth/session';
import { getSettings } from '@/lib/settings';
import { MediaSettingsForm } from '@/features/media/ui/components/media-settings-form';
import { verifyMediaStorage } from '@/features/media/server';

export const metadata: Metadata = { title: 'Media settings' };

export default async function MediaSettingsPage() {
  const user = await requireUser();
  if (!can(user, 'media.settings.manage')) redirect('/overview');
  const settings = (await getSettings()).media;
  const status = await verifyMediaStorage(settings.provider);
  return (
    <div className="space-y-5">
      <PageHeader
        title="Media settings"
        description="Storage backend, public media URL and upload restrictions for the central media library. S3 credentials are read from environment variables only and are never stored here."
      />
      <MediaSettingsForm initial={settings} providerStatus={status} />
    </div>
  );
}
