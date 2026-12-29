import type { ProviderDefinition } from '@/features/integrations/domain/provider-definition';

/**
 * Google provider declaration. One Google connection provides both Google
 * Drive (storage) and Google Sheets (spreadsheet) services. The credential
 * fields below drive the Super Administrator settings form generically —
 * adding a field here is the only change needed to expose it in the UI.
 */
export const GOOGLE_PROVIDER_DEFINITION: ProviderDefinition = {
  id: 'google',
  name: 'Google',
  description: 'Connect a Google account to use Google Drive files and Google Sheets spreadsheets from BMS.',
  authMethod: 'oauth2',
  credentialFields: [
    {
      key: 'clientId',
      label: 'OAuth Client ID',
      type: 'text',
      secret: false,
      required: true,
      helpText: 'From Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client ID.',
    },
    {
      key: 'clientSecret',
      label: 'OAuth Client Secret',
      type: 'secret',
      secret: true,
      required: true,
    },
    {
      key: 'apiKey',
      label: 'Google API Key (optional, for Picker)',
      type: 'secret',
      secret: true,
      required: false,
      helpText: 'Optional. Used by future Google Picker flows; Drive access itself uses OAuth tokens.',
    },
  ],
  services: [
    {
      id: 'storage',
      name: 'Google Drive',
      description: 'List, upload, download, organize and trash files in the connected account\u2019s Drive.',
    },
    {
      id: 'spreadsheet',
      name: 'Google Sheets',
      description: 'Create spreadsheets and read, write, append and clear cell ranges.',
    },
  ],
};
