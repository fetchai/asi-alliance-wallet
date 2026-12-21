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
    // Production webpack loads binary/vector assets through file/url loaders;
    // jest mirrors that with a transformer so each asset keeps its own module
    // identity (a shared moduleNameMapper stub would merge distinct asset
    // paths into one module and leak per-asset jest.mock factories across
    // unrelated assets).
    "\\.(png|jpe?g|gif|webp|svg|woff2?|ttf|eot|ico)$":
      "<rootDir>/test/jest-asset-transformer.cjs",
  },
  transformIgnorePatterns: [
    "/node_modules/(?!.*node_modules/)(?!(@noble|@scure|@cosmjs|cosmjs-types|bitcoin-address-validation|base58-js|sha256-uint8array)/)",
  ],
  resolver: require.resolve("../background/test/cardano-resolver.cjs"),
  testEnvironment: "node",
  // Same Node < 19 WebCrypto global polyfill: the
  // src/stores/cardano-family-guards.test.ts loads the built
  // @keplr-wallet/stores query module, which uses the bare `crypto` global.
  setupFiles: ["<rootDir>/test/jest-crypto-setup.cjs"],
  moduleNameMapper: {
    "\\.(css|scss|sass)$": "identity-obj-proxy",
    // Same alias mappings the production webpack config defines, so suites
    // resolve the identical modules the bundle ships.
    "^@new-components/(.*)$": "<rootDir>/src/new-components/$1",
    "^@new-layouts/(.*)$": "<rootDir>/src/new-layouts/$1",
    "^@components/(.*)$": "<rootDir>/src/components/$1",
    "^@components-v2/(.*)$": "<rootDir>/src/components-v2/$1",
    "^@layouts/(.*)$": "<rootDir>/src/layouts/$1",
    "^@layouts-v2/(.*)$": "<rootDir>/src/layouts-v2/$1",
    "^@chatStore/(.*)$": "<rootDir>/src/stores/chats/$1",
    "^@graphQL/(.*)$": "<rootDir>/src/graphQL/$1",
    "^@chatTypes/(.*)$": "<rootDir>/src/@types/chat/$1",
    "^@hooks/(.*)$": "<rootDir>/src/hooks/$1",
    "^@assets/(.*)$": "<rootDir>/src/public/assets/$1",
    "^@utils/(.*)$": "<rootDir>/src/utils/$1",
  },
  testMatch: ["**/src/**/?(*.)+(spec|test).[jt]s?(x)"],
  // Every DOM (jsdom) suite is executed exactly once, under
  // jest.jsdom.config.js; the node config excludes all of them.
  testPathIgnorePatterns: [
    "/node_modules/",
    "/src/pages-new/send/send-phase-2\\.flow-ui\\.test\\.tsx$",
    "/src/pages-new/send/send-phase-2-display\\.test\\.tsx$",
    "/src/components-v2/form/coin-input\\.flow\\.test\\.tsx$",
    "/src/pages-new/keyring-dev/set-key-ring-page\\.test\\.tsx$",
    "/src/components-v2/transx-status/index\\.tracking\\.test\\.tsx$",
    "/src/pages-new/register/mnemonic/recover-mnemonic\\.ui\\.test\\.tsx$",
    "/src/components-v2/checkbox/checkbox\\.test\\.tsx$",
    "/src/pages-new/bridge/bridge-page\\.test\\.tsx$",
    "/src/pages-new/main/cardano-identity\\.test\\.tsx$",
    "/src/layouts-v2/header/chain-list\\.cardano\\.test\\.tsx$",
    "/src/pages/chain/suggest/approval\\.ui\\.test\\.tsx$",
    "/src/pages/approveSwitchChainPage/approval\\.ui\\.test\\.tsx$",
    "/src/pages-new/more/cardano/blockfrost-api/index\\.ui\\.test\\.tsx$",
    "/src/pages-new/more/token/add/index\\.ui\\.test\\.tsx$",
    "/src/pages-new/activity/cardano/details\\.ui\\.test\\.tsx$",
    "/src/pages-new/activity/cardano/transactions\\.ui\\.test\\.tsx$",
    "/src/pages-new/main/cardano-financial\\.ui\\.test\\.tsx$",
    "/src/stores/root\\.cross-view\\.test\\.ts$",
    "/src/pages/approveSwitchAccountPage/index\\.test\\.tsx$",
    "/src/pages-new/send/cardano-send\\.integration\\.test\\.tsx$",
  ],
};
