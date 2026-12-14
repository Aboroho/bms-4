import Module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

// Map the `server-only` guard to its published empty build. The package exposes
// ./empty.js under the "react-server" condition; tsx compiles to CommonJS, so
// the guard would otherwise throw at require() time.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolve(request, ...rest) {
  if (request === 'server-only') {
    return path.join(process.cwd(), 'node_modules', 'server-only', 'empty.js');
  }
  return originalResolve.call(this, request, ...rest);
};
