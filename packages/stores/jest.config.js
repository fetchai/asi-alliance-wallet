// Default `test` harness, based on packages/background/jest.config.js.
// Minimal settings only:
// - the background transform chain (ts-jest for TS, babel-jest for the ESM
//   node_modules allowlist such as @scure/base nested under @cosmjs/encoding),
// - module identity mapping so relative src imports and @keplr-wallet/stores
//   resolve to the SAME src instance the specs spy on,
// - the Node webcrypto setup file, inlined as package-local test tooling.
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      { diagnostics: false, tsconfig: { jsx: "react-jsx" } },
    ],
    "^.+\\.m?js$": [
      "babel-jest",
      {
        presets: [
          [
            "@babel/preset-env",
            { targets: { node: "current" }, modules: "commonjs" },
          ],
        ],
      },
    ],
  },
  transformIgnorePatterns: [
    "/node_modules/(?!.*node_modules/)(?!(@noble|@scure|@cosmjs|cosmjs-types|bitcoin-address-validation|base58-js|sha256-uint8array)/)",
  ],
  moduleNameMapper: {
    "^@keplr-wallet/stores$": "<rootDir>/src/index.ts",
    "^@keplr-wallet/stores-etc$": "<rootDir>/../stores-etc/src/index.ts",
  },
  // Same resolver as the base config: the ESM-only base58-js (via
  // bitcoin-address-validation) needs the import-conditions resolution.
  resolver: require.resolve("../background/test/cardano-resolver.cjs"),
  setupFiles: ["<rootDir>/test/jest-setup.cjs"],
  watchman: false,
  testMatch: ["**/src/**/?(*.)+(spec|test).[jt]s?(x)"],
};
