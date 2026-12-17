// Prisma 6's pg adapter does not map PostgreSQL's built-in `name` OID (19) to
// a Prisma column type. The JavaScript schema engine reads catalog name columns
// during migrate deploy/db push, so expose those metadata fields as text; the
// underlying PostgreSQL values are already decoded as strings by node-postgres.
const PATCHED_QUERY = Symbol('bms.pg-name-type-compat');

function normalizeCatalogNameFields(result) {
  for (const field of result?.fields ?? []) {
    if (field.dataTypeID === 19) field.dataTypeID = 25;
  }
  return result;
}

function patchClient(client) {
  if (client[PATCHED_QUERY]) return;
  const query = client.query.bind(client);
  client.query = (...args) => {
    const callbackIndex = args.length - 1;
    const callback = args[callbackIndex];
    if (typeof callback === 'function') {
      args[callbackIndex] = (error, result) => {
        if (!error) normalizeCatalogNameFields(result);
        callback(error, result);
      };
      return query(...args);
    }

    const result = query(...args);
    return result && typeof result.then === 'function'
      ? result.then(normalizeCatalogNameFields)
      : result;
  };
  Object.defineProperty(client, PATCHED_QUERY, { value: true });
}

function patchPool(pool) {
  const connect = pool.connect.bind(pool);
  pool.connect = (...args) => {
    const callback = args[0];
    if (typeof callback === 'function') {
      return connect((error, client, release) => {
        if (!error && client) patchClient(client);
        callback(error, client, release);
      });
    }
    return connect(...args).then((client) => {
      patchClient(client);
      return client;
    });
  };
}

/** Keep the Prisma 6 JavaScript schema engine adapter compatible with pg catalog names. */
export function patchPrismaPgCatalogNames(factory) {
  const patchAdapter = (adapter) => {
    patchPool(adapter.underlyingDriver());
    return adapter;
  };
  const connect = factory.connect.bind(factory);
  factory.connect = async () => patchAdapter(await connect());
  const connectToShadowDb = factory.connectToShadowDb.bind(factory);
  factory.connectToShadowDb = async () => patchAdapter(await connectToShadowDb());
  return factory;
}
