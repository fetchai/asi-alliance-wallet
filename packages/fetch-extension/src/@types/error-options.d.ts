// Solana references ErrorOptions while the extension targets ES2021.
// Keep this compatible with lib.es2022.error without changing Error itself.
interface ErrorOptions {
  cause?: unknown;
}
