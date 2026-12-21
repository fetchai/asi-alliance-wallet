// Node webcrypto setup, inlined as package-local test tooling so the
// default config stays self-contained.
Object.defineProperty(globalThis, "crypto", {
  configurable: true,
  value: require("node:crypto").webcrypto,
});
