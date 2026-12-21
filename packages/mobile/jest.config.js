/*
  Mobile jest harness: the react-native preset plus the workspace module
  mapping, so `src/styles/builder/builder.spec.ts` and the wiring suites run on
  one harness. The moduleNameMapper makes tests resolve @keplr-wallet/* to the
  in-repo workspace builds (packages/<pkg>/build) instead of the stale
  published 0.12.12 copies under packages/mobile/node_modules. Order matters:
  the specific default-chain subpath maps first, then the generic package
  mapping.
*/
module.exports = {
  preset: "react-native",
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"],
  moduleNameMapper: {
    "^@keplr-wallet/background/chains/default-chain$":
      "<rootDir>/../background/build/chains/default-chain.js",
    "^@keplr-wallet/([^/]+)$": "<rootDir>/../$1/build/index.js",
  },
};
