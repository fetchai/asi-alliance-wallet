// Shared DOM setup for UI suites. DOM suites get a real JSDOM document while
// staying in the Node test environment: Node SDK Buffers/typed arrays and the
// crypto/SDK class identity (bitcoinjs-lib initEccLib, @noble ecc) stay in a
// single realm, which the second VM realm of `testEnvironment: jsdom` breaks.
// The global list adds the DOM classes the current
// product components touch (react-hook-form checks FileList/File instances,
// forms use FormData/Blob, widgets schedule animation frames).
const { JSDOM } = require("jsdom");
Object.defineProperty(globalThis, "crypto", {
  configurable: true,
  value: require("node:crypto").webcrypto,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://extension.invalid/",
  // Same option the jsdom environments use: provides
  // requestAnimationFrame without pulling a second VM realm.
  pretendToBeVisual: true,
});
const copyKeys = [
  "window",
  "document",
  "navigator",
  "location",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLFormElement",
  "HTMLAnchorElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "HTMLButtonElement",
  "HTMLImageElement",
  "HTMLUnknownElement",
  "Element",
  "Node",
  "NodeList",
  "Text",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "InputEvent",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "FileList",
  "File",
  "Blob",
  "FormData",
  "Image",
  "XMLHttpRequest",
  "matchMedia",
];
for (const key of copyKeys) {
  let source = dom.window[key];
  if (source === undefined) continue;
  // Widen to related classes reachable on the window (e.g. ShadowRoot).
  const value =
    key === "window"
      ? dom.window
      : typeof source === "function" && !("prototype" in source)
      ? source.bind(dom.window)
      : source;
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}
// Anything else the mounted product components reference from the DOM realm
// (class identities used by instanceof checks) is copied when it is absent
// from the Node global — never shadowing Node/Jest runtime primitives.
const protectedGlobals = new Set([
  "window",
  "self",
  "globalThis",
  "global",
  "module",
  "require",
  "process",
  "console",
  "Buffer",
  "URL",
  "URLSearchParams",
  "TextEncoder",
  "TextDecoder",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "setImmediate",
  "queueMicrotask",
  "performance",
  "AbortController",
  "AbortSignal",
  "fetch",
  "Headers",
  "Request",
  "Response",
  "Blob",
  "File",
  "FormData",
  "crypto",
]);
for (const key in dom.window) {
  if (protectedGlobals.has(key)) continue;
  if (key in globalThis && !copyKeys.includes(key)) continue;
  let value;
  try {
    value = dom.window[key];
  } catch {
    continue;
  }
  if (value === undefined || value === null) continue;
  if (typeof value === "function" && !("prototype" in value))
    value = value.bind(dom.window);
  try {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  } catch {
    // not overridable in this Node version — the suite falls back to whatever
    // the Node realm provides
  }
}
// Extension-message interface for tests that mount CardanoSend without a
// native host.
if (typeof globalThis.browser === "undefined") {
  globalThis.browser = {
    runtime: { onMessage: { addListener() {}, removeListener() {} } },
  };
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  // stop() quiesces the jsdom timer/task queue before close() tears down.
  try {
    dom.window.stop();
  } catch {
    // noop
  }
  try {
    dom.window.close();
  } catch {
    // noop
  }
});
