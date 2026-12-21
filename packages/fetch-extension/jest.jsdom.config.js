// UI suites: real JSDOM document provided by test/jest-dom-setup.cjs while
// the test environment stays "node". Reason: mixing a second VM realm
// (`testEnvironment: jsdom`) with the Node Buffer/typed-array SDK chain
// breaks crypto class identity (e.g. bitcoinjs-lib initEccLib). Every DOM
// suite listed here is excluded from jest.config.js, so each suite executes
// exactly once across test:node/test:ui.
module.exports = {
  ...require("./jest.config"),
  testEnvironment: "node",
  testEnvironmentOptions: {
    url: "https://extension.invalid/",
    customExportConditions: ["node", "node-addons"],
  },
  setupFilesAfterEnv: ["<rootDir>/test/jest-dom-setup.cjs"],
  testMatch: [
    "<rootDir>/src/components-v2/checkbox/checkbox.test.tsx",
    "<rootDir>/src/pages-new/bridge/bridge-page.test.tsx",
    "<rootDir>/src/pages-new/main/cardano-identity.test.tsx",
    "<rootDir>/src/layouts-v2/header/chain-list.cardano.test.tsx",
    "<rootDir>/src/pages/chain/suggest/approval.ui.test.tsx",
    "<rootDir>/src/pages/approveSwitchChainPage/approval.ui.test.tsx",
    "<rootDir>/src/pages-new/more/cardano/blockfrost-api/index.ui.test.tsx",
    "<rootDir>/src/pages-new/send/send-phase-2.flow-ui.test.tsx",
    "<rootDir>/src/pages-new/send/send-phase-2-display.test.tsx",
    "<rootDir>/src/components-v2/form/coin-input.flow.test.tsx",
    "<rootDir>/src/pages-new/keyring-dev/set-key-ring-page.test.tsx",
    "<rootDir>/src/components-v2/transx-status/index.tracking.test.tsx",
    "<rootDir>/src/pages-new/register/mnemonic/recover-mnemonic.ui.test.tsx",
    "<rootDir>/src/pages-new/more/token/add/index.ui.test.tsx",
    "<rootDir>/src/pages-new/activity/cardano/details.ui.test.tsx",
    "<rootDir>/src/pages-new/activity/cardano/transactions.ui.test.tsx",
    "<rootDir>/src/pages-new/main/cardano-financial.ui.test.tsx",
    "<rootDir>/src/stores/root.cross-view.test.ts",
    "<rootDir>/src/pages/approveSwitchAccountPage/index.test.tsx",
    "<rootDir>/src/pages-new/send/cardano-send.integration.test.tsx",
  ],
  testPathIgnorePatterns: ["/node_modules/"],
};
