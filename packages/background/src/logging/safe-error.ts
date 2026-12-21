const OPERATIONS = [
  "background-chain-migration",
  "phishing-list-fetch",
  "phishing-list-domain",
] as const;

type LogOperation = (typeof OPERATIONS)[number];

/**
 * Error values are untrusted: even name/message or property enumeration can
 * invoke user code. Emit static categories only; never inspect the error.
 */
export function formatErrorForLog(_error: unknown, operation?: LogOperation) {
  return {
    name: "OperationError",
    message: "Operation failed",
    operation: OPERATIONS.find((allowed) => allowed === operation) ?? "unknown",
  };
}
