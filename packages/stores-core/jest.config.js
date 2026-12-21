// Default `test` harness, based on packages/background/jest.config.js.
// Minimal settings only:
// background transform chain (babel-jest for the ESM node_modules allowlist),
// module identity mapping so src and package imports resolve to one instance
// (keyring specs import ../background/src, which imports @keplr-wallet/stores-core),
// and the package-local Node webcrypto setup file.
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
    "^@keplr-wallet/stores$": "<rootDir>/../stores/src/index.ts",
    "^@keplr-wallet/stores-core$": "<rootDir>/src/index.ts",
    "^@keplr-wallet/stores-etc$": "<rootDir>/../stores-etc/src/index.ts",
  },
  // Same resolver as the base config: the ESM-only base58-js (via
  // bitcoin-address-validation, reached from ../background/src) needs the
  // import-conditions resolution.
  resolver: require.resolve("../background/test/cardano-resolver.cjs"),
  setupFiles: ["<rootDir>/test/jest-setup.cjs"],
  watchman: false,
  testMatch: ["**/src/**/?(*.)+(spec|test).[jt]s?(x)"],
};
