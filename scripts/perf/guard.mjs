/**
 * Shared safety guard for the performance tooling.
 *
 * The perf scripts only ever touch a disposable database: the host must be a
 * local socket/localhost and the database name must contain "test" or "perf".
 * Production-like names (prod, live, main, app, bms) and the documented
 * application database are rejected outright. Nothing here is run by the app.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '']);

export function assertDisposableDatabase(rawUrl, label = 'database') {
  if (!rawUrl) throw new Error(`${label}: connection string is required`);
  const url = new URL(rawUrl);
  const dbName = url.pathname.replace(/^\//, '');
  const socketHost = url.searchParams.get('host');
  const host = socketHost ?? url.hostname;
  const localSocket = Boolean(socketHost && socketHost.startsWith('/tmp/'));
  if (!LOCAL_HOSTS.has(host) && !localSocket) {
    throw new Error(`${label}: refusing non-local host "${host}"`);
  }
  if (url.port === '55439') {
    throw new Error(`${label}: port 55439 is the documented application database and is never used`);
  }
  if (!/(test|perf)/i.test(dbName)) {
    throw new Error(`${label}: database name must contain "test" or "perf"`);
  }
  if (/prod|live|staging|^bms$|^app$|^main$/i.test(dbName)) {
    throw new Error(`${label}: refusing production-like database name "${dbName}"`);
  }
  return { url, dbName, host };
}
