// Jest transformer for binary/vector assets (webpack file/url loaders in
// production). Each asset becomes its own tiny CommonJS module exporting a
// stable stub URL, so per-asset jest.mock factories stay independent.
const path = require("path");

module.exports = {
  getCacheKey() {
    return "jest-asset-transformer-v1";
  },
  process(_sourceText, sourcePath) {
    // Per-file identity with a basename payload.
    return {
      code: `module.exports = ${JSON.stringify(path.basename(sourcePath))};`,
    };
  },
};
