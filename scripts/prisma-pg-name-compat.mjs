// Prisma 6's pg adapter exposes PostgreSQL's internal `char` (OID 18) and
// `name` (OID 19) catalog types to the JavaScript schema engine, which cannot
// deserialize them as column types. Catalog metadata values already arrive as
// strings from node-postgres, so normalize only their result metadata to text.
const PATCHED_QUERY = Symbol('bms.pg-catalog-type-compat');
const CATALOG_TEXT_COMPAT_OIDS = new Set([18, 19]);

function normalizeCatalogMetadataFields(result) {
  for (const field of result?.fields ?? []) {
    if (CATALOG_TEXT_COMPAT_OIDS.has(field.dataTypeID)) field.dataTypeID = 25;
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
        if (!error) normalizeCatalogMetadataFields(result);
        callback(error, result);
      };
      return query(...args);
    }

    const result = query(...args);
    return result && typeof result.then === 'function'
      ? result.then(normalizeCatalogMetadataFields)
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

/** Keep the Prisma 6 JavaScript schema engine adapter compatible with pg catalog char/name types. */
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
