module.exports = {
  preset: "ts-jest",
  transform: {
    "^.+\\.tsx?$": "ts-jest",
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
  resolver: require.resolve("../background/test/cardano-resolver.cjs"),
  testEnvironment: "node",
  // Node < 19 (CI test.yml pins node-version 18) does not expose the global
  // WebCrypto object that src/cardano/index.native.ts uses; provide it from
  // the built-in `crypto` module before test modules load.
  setupFiles: ["<rootDir>/test/jest-crypto-setup.cjs"],
  testMatch: ["**/src/**/?(*.)+(spec|test).[jt]s?(x)"],
};
