export async function resolve(specifier, context, next) {
  // Appending a query marks the import so Node's loader treats it as WebAssembly.
  return next(specifier.endsWith('.wasm') ? `${specifier}?module` : specifier, context);
}
