import type { ProviderDefinition } from '@/features/integrations/domain/provider-definition';

import { GOOGLE_SPREADSHEET_SCOPES, GOOGLE_STORAGE_SCOPES } from './auth';

/**
 * Google provider declaration. Google Drive (`storage`) and Google Sheets
 * (`spreadsheet`) are independent services: each connection authorizes one
 * service with only that service's scopes, under the same provider-level
 * platform credentials. The credential fields below drive the Super
 * Administrator settings form generically — adding a field here is the only
 * change needed to expose it in the UI.
 */
export const GOOGLE_PROVIDER_DEFINITION: ProviderDefinition = {
  id: 'google',
  name: 'Google',
  description: 'Connect a Google account to use Google Drive files and Google Sheets spreadsheets from BMS.',
  logoPath: '/integrations/providers/google.svg',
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
      helpText:
        'Optional. Public browser key used by the Google Picker workbook flow (restrict it to this app\u2019s origin and the Picker API); Drive access itself uses OAuth tokens.',
    },
    {
      key: 'projectNumber',
      label: 'Google Cloud Project Number (for Picker)',
      type: 'text',
      secret: false,
      required: false,
      helpText:
        'Numeric Google Cloud project number (not the project ID) from Cloud Console \u2192 Dashboard. Required by the Picker (setAppId) when authorizing with the drive.file scope.',
    },
  ],
  services: [
    {
      id: 'storage',
      name: 'Google Drive',
      description: 'Store and retrieve files using the connected Google account.',
      logoPath: '/integrations/services/google-drive.svg',
      oauthScopes: GOOGLE_STORAGE_SCOPES,
    },
    {
      id: 'spreadsheet',
      name: 'Google Sheets',
      description: 'Create spreadsheets, read data, update cells and append rows.',
      logoPath: '/integrations/services/google-sheets.svg',
      oauthScopes: GOOGLE_SPREADSHEET_SCOPES,
    },
  ],
};
