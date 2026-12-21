// Default `test` harness extended with the minimal transform/identity
// settings shared with packages/background/jest.config.js and
// packages/cardano/jest.integration.config.js,
// plus the base58-js resolver conditions. Required because the public-package
// integration spec below reaches ESM node_modules (@scure/base via bitcoin
// validators).
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  transform: {
    "^.+\\.tsx?$": ["ts-jest", { tsconfig: "<rootDir>/tsconfig.test.json" }],
    "^.+\\.m?js$": [
      "babel-jest",
      {
        presets: [
          [
            "@babel/preset-env",
            { targets: { node: "18" }, modules: "commonjs" },
          ],
        ],
      },
    ],
  },
  transformIgnorePatterns: [
    "/node_modules/(?!.*node_modules/)(?!(@scure|@noble|@cosmjs|cosmjs-types|bitcoin-address-validation|base58-js|sha256-uint8array)/)",
  ],
  resolver: "<rootDir>/test/cardano-resolver.cjs",
  testMatch: ["**/src/**/?(*.)+(spec|test).[jt]s?(x)"],
};
