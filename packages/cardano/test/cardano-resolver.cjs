// Copy of packages/background/test/cardano-resolver.cjs: keeps the ESM-only
// base58-js import conditions working under this Node CJS jest harness.
module.exports = (request, options) =>
  options.defaultResolver(
    request,
    request === "base58-js" || request.startsWith("base58-js/")
      ? { ...options, conditions: ["import", "node", "default"] }
      : options
  );
