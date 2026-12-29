/**
 * Google provider adapter package. The integrations feature's registry
 * imports the definition and factories from here; consuming features never
 * import this module.
 */

export { GOOGLE_PROVIDER_DEFINITION } from './definition';
export {
  GOOGLE_SCOPES,
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_TOKEN_URL,
  GOOGLE_USERINFO_URL,
  GOOGLE_OAUTH_CALLBACK_PATH,
  buildGoogleAuthorizeUrl,
  exchangeGoogleCode,
  fetchGoogleIdentity,
  googleRedirectUri,
  refreshGoogleAccessToken,
  type GoogleIdentity,
  type GoogleTokenBundle,
} from './auth';
export {
  GoogleApiClient,
  fetchGoogleHttp,
  googleErrorDetails,
  type GoogleHttpClient,
  type GoogleHttpRequest,
  type GoogleHttpResponse,
} from './http';
export { createGoogleDriveService, type GoogleServiceDeps } from './drive';
export { createGoogleSheetsService } from './sheets';
