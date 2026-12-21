// The registration flow imports the same ESM dependencies as background.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const background = require("../background/jest.config.js");

module.exports = {
  transform: background.transform,
  transformIgnorePatterns: background.transformIgnorePatterns,
  resolver: background.resolver,
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/src/**/?(*.)+(spec|test).[jt]s?(x)"],
};
