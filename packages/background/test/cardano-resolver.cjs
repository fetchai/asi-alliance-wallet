module.exports = (request, options) =>
  options.defaultResolver(
    request,
    request === "base58-js" || request.startsWith("base58-js/")
      ? { ...options, conditions: ["import", "node", "default"] }
      : options
  );
