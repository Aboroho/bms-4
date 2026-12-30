/**
 * Google provider adapter package. The integrations feature's registry
 * imports the definition and factories from here; consuming features never
 * import this module.
 */

export { GOOGLE_PROVIDER_DEFINITION } from './definition';
export {
  GOOGLE_IDENTITY_SCOPES,
  GOOGLE_STORAGE_SCOPES,
  GOOGLE_SPREADSHEET_SCOPES,
  GOOGLE_DRIVE_METADATA_READONLY_SCOPE,
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_TOKEN_URL,
  GOOGLE_USERINFO_URL,
  GOOGLE_OAUTH_CALLBACK_PATH,
  buildGoogleAuthorizeUrl,
  exchangeGoogleCode,
  fetchGoogleIdentity,
  refreshGoogleAccessToken,
  testGoogleServiceAccess,
  type GoogleIdentity,
  type GoogleTokenBundle,
} from './auth';
export {
  resolveGoogleOAuthConfig,
  type GoogleOAuthConfig,
  type GoogleOAuthConfigSource,
} from './oauth-config';
export {
  GoogleApiClient,
  fetchGoogleHttp,
  googleErrorDetails,
  type GoogleHttpClient,
  type GoogleHttpRequest,
  type GoogleHttpResponse,
} from './http';
export { createGoogleDriveService, listGoogleSpreadsheetFiles, type GoogleServiceDeps } from './drive';
export { createGoogleSheetsService } from './sheets';
