module.exports = {
  testEnvironment: "node",
  testMatch: ["**/test/cardano*.integration.cjs"],
  testTimeout: 30000,
  watchman: false,
  resolver: "<rootDir>/test/cardano-resolver.cjs",
  // The upstream KeyRing graph imports ESM Bitcoin validators. Transform their
  // syntax for this Node CJS harness; keep the real implementations and exports.
  transform: {
    "^.+\\.js$": [
      "babel-jest",
      { presets: [["@babel/preset-env", { targets: { node: "18" } }]] },
    ],
  },
  transformIgnorePatterns: [
    "/node_modules/(?!.*node_modules/)(?!(@scure|@noble|@cosmjs|cosmjs-types|bitcoin-address-validation|base58-js|sha256-uint8array)/)",
  ],
};
