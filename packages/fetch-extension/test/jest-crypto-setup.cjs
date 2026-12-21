// Minimal Node < 19 WebCrypto global polyfill for the jest Node environment.
if (typeof globalThis.crypto === "undefined") {
  const { webcrypto } = require("crypto");
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
  });
}
