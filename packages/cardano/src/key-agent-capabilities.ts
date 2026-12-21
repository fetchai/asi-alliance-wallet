import type {
  GroupedAddress,
  AccountAddressDerivationPath,
  AccountKeyDerivationPath,
} from "@cardano-sdk/key-management";
import { Serialization } from "@cardano-sdk/core";
import type { CardanoTransactionVerifiers } from "./transaction-authorization";
import { transactionAuthorizationDenied } from "./transaction-authorization";

export interface CardanoPublicKeyCapability {
  readonly accountIndex: number;
  readonly purpose: number;
  readonly chainId: Readonly<{ networkId: number; networkMagic: number }>;
  readonly extendedAccountPublicKey: string;
  deriveAddress(
    path: AccountAddressDerivationPath,
    stakeIndex: number
  ): Promise<GroupedAddress>;
  derivePublicKey(path: AccountKeyDerivationPath): Promise<string>;
  signBlob(...args: unknown[]): Promise<never>;
  signCip8Data(...args: unknown[]): Promise<never>;
  signTransaction(...args: unknown[]): Promise<never>;
}
const copy = <T>(value: T): T => structuredClone(value);
const facade = <T>(fields: T): T =>
  Object.freeze(Object.assign(Object.create(null), fields));

export function signingContextJson(value: unknown): string {
  const encode = (v: any): unknown => {
    if (v === undefined) return ["undefined"];
    if (v === null) return ["null"];
    if (typeof v === "bigint") return ["bigint", v.toString()];
    if (typeof v === "string" || typeof v === "boolean") return [typeof v, v];
    if (typeof v === "number" && Number.isFinite(v)) return ["number", v];
    if (v instanceof Uint8Array) return ["bytes", Array.from(v)];
    if (v instanceof Map)
      return ["map", [...v].map(([k, item]) => [encode(k), encode(item)])];
    if (Array.isArray(v)) return ["array", v.map(encode)];
    if (v && Object.prototype.toString.call(v) === "[object Object]")
      return [
        "object",
        Object.keys(v)
          .sort()
          .map((k) => [k, encode(v[k])]),
      ];
    throw new Error("Unsupported Cardano signing context");
  };
  return JSON.stringify(encode(value));
}

/** Raw agent and bound signer survive only in closures captured before SDK setup. */
export function createKeyAgentCapabilities(
  raw: any,
  assertActive: (operation: string) => void,
  verifiers?: CardanoTransactionVerifiers
): { publicView: CardanoPublicKeyCapability; sdkView: any } {
  const denied = async () => {
    assertActive("keyagent.denied");
    return transactionAuthorizationDenied();
  };
  const guarded = (name: string) => {
    const derive = raw[name].bind(raw);
    return async (...args: unknown[]) => {
      assertActive(`keyagent.${name}.before`);
      const snapshot = copy(args);
      const result = await derive(...snapshot);
      assertActive(`keyagent.${name}.after`);
      return copy(result);
    };
  };
  const metadata = {
    accountIndex: raw.accountIndex,
    purpose: raw.purpose,
    chainId: Object.freeze({ ...raw.chainId }),
    extendedAccountPublicKey: raw.extendedAccountPublicKey,
    deriveAddress: guarded("deriveAddress"),
    derivePublicKey: guarded("derivePublicKey"),
    signBlob: denied,
    signCip8Data: denied,
  };
  const publicView = facade({
    ...metadata,
    signTransaction: denied,
  }) as CardanoPublicKeyCapability;
  const sign = raw.signTransaction.bind(raw);
  const sdkView = facade({
    ...metadata,
    async signTransaction(body: any, context: unknown, options: unknown = {}) {
      assertActive("keyagent.signTransaction.before");
      if (!verifiers) transactionAuthorizationDenied();
      // Reconstruct using installed trusted serialization; never trust caller hash().
      const bodyCbor = Serialization.TransactionBody.fromCore(
        body.toCore()
      ).toCbor();
      const immutableBody = Serialization.TransactionBody.fromCbor(bodyCbor);
      if (body.toCbor() !== bodyCbor || body.hash() !== immutableBody.hash())
        throw new Error("Cardano signing body disagreement");
      const contextCopy = copy(context);
      const optionsCopy = copy(options);
      verifiers.consumeSigning(
        Object.freeze({
          bodyCbor,
          bodyHash: immutableBody.hash(),
          contextJson: signingContextJson(contextCopy),
          optionsJson: signingContextJson(optionsCopy),
        })
      );
      assertActive("keyagent.signTransaction.consumed");
      const result = await sign(immutableBody, contextCopy, optionsCopy);
      assertActive("keyagent.signTransaction.after");
      return result;
    },
  });
  return { publicView, sdkView };
}
