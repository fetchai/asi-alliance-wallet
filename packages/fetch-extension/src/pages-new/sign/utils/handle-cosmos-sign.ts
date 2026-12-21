import {
  connectAndSignEIP712WithLedger,
  connectAndSignWithLedger,
} from "./cosmos-ledger-sign";
// eslint-disable-next-line import/no-extraneous-dependencies
import { SignInteractionStore } from "@keplr-wallet/stores-core";
import {
  SignDocWrapper,
  serializeSignDoc,
  Bech32Address,
} from "@keplr-wallet/cosmos";
import KeystoneSDK, {
  KeystoneCosmosSDK,
  UR,
  utils,
} from "@keystonehq/keystone-sdk";
import {
  ErrInvalidPublicKey,
  ErrInvalidRequestId,
  ErrInvalidSignature,
  ErrInvalidSigner,
  ErrModuleKeystoneSign,
  KeystoneKeys,
  KeystoneUR,
  getPathFromPubKey,
} from "../../../utils/keystone";
import { escapeHTML } from "@keplr-wallet/common";
import { Hash, PubKeySecp256k1 } from "@keplr-wallet/crypto";
import { KeplrError } from "@keplr-wallet/router";
import { LedgerOptions } from "./ledger-types";

export interface KeystoneOptions {
  scanQRCode: (request: KeystoneUR) => Promise<KeystoneUR>;
}

export type PreSignOptions = LedgerOptions | KeystoneOptions;

export function getCosmosKeystoneSignBytes(wrapper: SignDocWrapper): Buffer {
  if (wrapper.mode === "direct") {
    return Buffer.from(wrapper.protoSignDoc.toBytes());
  }

  const doc = wrapper.aminoSignDoc;
  // Match the background Amino transaction result. ADR-36 bypasses memo edits.
  return Buffer.from(
    serializeSignDoc(
      wrapper.isADR36SignDoc ? doc : { ...doc, memo: escapeHTML(doc.memo) }
    )
  );
}

export const handleCosmosPreSign = async (
  interactionData: NonNullable<SignInteractionStore["waitingData"]>,
  signDocWrapper: SignDocWrapper,
  options?: PreSignOptions
): Promise<Uint8Array | undefined> => {
  switch (interactionData.data.keyType) {
    case "ledger": {
      const appData = interactionData.data.keyInsensitive;
      if (!appData) {
        throw new Error("Invalid ledger app data");
      }
      if (typeof appData !== "object") {
        throw new Error("Invalid ledger app data");
      }
      if (!appData["bip44Path"] || typeof appData["bip44Path"] !== "object") {
        throw new Error("Invalid ledger app data");
      }

      const bip44Path = appData["bip44Path"] as {
        account: number;
        change: number;
        addressIndex: number;
      };

      if ("eip712" in interactionData.data && interactionData.data.eip712) {
        const publicKey = Buffer.from(
          (appData["Ethereum"] as any)["pubKey"],
          "hex"
        );
        if (publicKey.length === 0) {
          throw new Error("Invalid ledger app data");
        }

        return await connectAndSignEIP712WithLedger(
          (options as LedgerOptions).useWebHID,
          publicKey,
          bip44Path,
          signDocWrapper.aminoSignDoc,
          interactionData.data.eip712,
          (options as LedgerOptions).signEthPlainJSON || false
        );
      }

      let ledgerApp = "Cosmos";
      let publicKey: Uint8Array = new Uint8Array(0);

      if (appData["Terra"]) {
        ledgerApp = "Terra";
        publicKey = Buffer.from(
          (appData["Terra"] as any)["pubKey"],
          "hex"
        ) as Uint8Array;
      } else if (appData["Secret"]) {
        ledgerApp = "Secret";
        publicKey = Buffer.from(
          (appData["Secret"] as any)["pubKey"],
          "hex"
        ) as Uint8Array;
      } else if (appData["THORChain"]) {
        ledgerApp = "THORChain";
        publicKey = Buffer.from(
          (appData["THORChain"] as any)["pubKey"],
          "hex"
        ) as Uint8Array;
      } else {
        publicKey = Buffer.from(
          (appData["Cosmos"] as any)["pubKey"],
          "hex"
        ) as Uint8Array;
      }

      if (publicKey.length === 0) {
        throw new Error("Invalid ledger app data");
      }

      if (!signDocWrapper) {
        throw new Error("Sign doc not found");
      }

      return await connectAndSignWithLedger(
        (options as LedgerOptions).useWebHID,
        ledgerApp,
        publicKey,
        bip44Path,
        signDocWrapper.aminoSignDoc
      );
    }
    case "keystone": {
      if (!options || !("scanQRCode" in options)) {
        throw new Error("Keystone Cosmos QR transport is unavailable");
      }
      if ("eip712" in interactionData.data && interactionData.data.eip712) {
        throw new Error("Keystone QR signing is unavailable for Ethermint");
      }

      const { keyInsensitive, signer } = interactionData.data;
      if (keyInsensitive["connectionType"] === "USB") {
        throw new Error("Keystone USB signing is unavailable here");
      }

      const sdk = new KeystoneSDK({ origin: "ASI Alliance Extension" });
      const publicKey = Buffer.from(interactionData.data.pubKey);
      const signerKey = new PubKeySecp256k1(publicKey);
      const path = getPathFromPubKey(
        keyInsensitive["keys"] as KeystoneKeys,
        publicKey.toString("hex")
      );
      if (
        path === null ||
        !Buffer.from(Bech32Address.fromBech32(signer).address).equals(
          signerKey.getCosmosAddress()
        )
      ) {
        throw new KeplrError(
          ErrModuleKeystoneSign,
          ErrInvalidSigner,
          "Invalid signer"
        );
      }

      const requestId = utils.uuid.v4();
      const signBytes = getCosmosKeystoneSignBytes(signDocWrapper);
      const ur = sdk.cosmos.generateSignRequest({
        requestId,
        signData: signBytes.toString("hex"),
        dataType:
          signDocWrapper.mode === "amino"
            ? KeystoneCosmosSDK.DataType.amino
            : KeystoneCosmosSDK.DataType.direct,
        accounts: [
          { path, xfp: keyInsensitive["xfp"] as string, address: signer },
        ],
      });
      const response = await options.scanQRCode({
        type: ur.type,
        cbor: ur.cbor.toString("hex"),
      });

      let signResult;
      try {
        signResult = sdk.cosmos.parseSignature(
          new UR(Buffer.from(response.cbor, "hex"), response.type)
        );
      } catch (e) {
        throw new KeplrError(
          ErrModuleKeystoneSign,
          ErrInvalidSignature,
          e.message || "Invalid signature"
        );
      }

      if (signResult.requestId !== requestId) {
        throw new KeplrError(
          ErrModuleKeystoneSign,
          ErrInvalidRequestId,
          "Invalid request id"
        );
      }
      if (signResult.publicKey !== publicKey.toString("hex")) {
        throw new KeplrError(
          ErrModuleKeystoneSign,
          ErrInvalidPublicKey,
          "Invalid public key"
        );
      }

      const signature = Buffer.from(signResult.signature, "hex");
      if (
        signature.length !== 64 ||
        !signerKey.verifyDigest32(Hash.sha256(signBytes), signature)
      ) {
        throw new KeplrError(
          ErrModuleKeystoneSign,
          ErrInvalidSignature,
          "Invalid signature for the approved payload"
        );
      }
      return signature;
    }
    default:
      return;
  }
};
