import {
  Bech32Address,
  makeADR36AminoSignDoc,
  serializeSignDoc,
  SignDocWrapper,
} from "@keplr-wallet/cosmos";
import { Hash, PrivKeySecp256k1 } from "@keplr-wallet/crypto";
import { SignInteractionStore } from "@keplr-wallet/stores-core";
// eslint-disable-next-line import/no-extraneous-dependencies
import {
  CosmosSignature,
  CosmosSignRequest,
  SignDataType,
} from "@keystonehq/bc-ur-registry-cosmos";
import { handleCosmosPreSign, KeystoneOptions } from "./handle-cosmos-sign";

jest.mock("./cosmos-ledger-sign", () => ({}));

const key = new PrivKeySecp256k1(Buffer.alloc(32, 5));
const publicKey = Buffer.from(key.getPubKey().toBytes());
const signer = new Bech32Address(key.getPubKey().getCosmosAddress()).toBech32(
  "cosmos"
);
const path = "m/44'/118'/0'/0/0";
const amino = {
  chain_id: "cosmoshub-4",
  account_number: "1",
  sequence: "0",
  fee: { gas: "1234", amount: [] },
  msgs: [],
  memo: "edited <memo> &",
};
const wrapper = SignDocWrapper.fromAminoSignDoc(amino);
const aminoBytes = Buffer.from(
  serializeSignDoc({ ...amino, memo: "edited \\u003cmemo\\u003e \\u0026" })
);
const request: NonNullable<SignInteractionStore["waitingData"]> = {
  type: "request-sign-cosmos",
  isInternal: false,
  id: "00112233445566778899aabbccddeeff",
  data: {
    keyType: "keystone",
    keyId: "vault-keystone",
    origin: "https://public.example",
    mode: "amino",
    signDoc: amino,
    signOptions: {},
    signDocWrapper: wrapper,
    keyInsensitive: {
      xfp: "abcd1234",
      keys: { [path]: { pubKey: publicKey.toString("hex") } },
    },
    pubKey: publicKey,
    signer,
    chainId: amino.chain_id,
  },
};

function sign(bytes: Uint8Array) {
  const { r, s } = key.signDigest32(Hash.sha256(bytes));
  return Buffer.concat([r, s]);
}

function transport(
  reply: (request: CosmosSignRequest) => {
    signature?: Buffer;
    id?: Buffer;
    pubKey?: Buffer;
  } = () => ({})
): KeystoneOptions {
  return {
    async scanQRCode(ur) {
      expect(ur.type).toBe("cosmos-sign-request");
      const decoded = CosmosSignRequest.fromCBOR(Buffer.from(ur.cbor, "hex"));
      expect(decoded.getDerivationPaths()).toEqual([path.slice(2)]);
      expect(decoded.getAddress()).toEqual([signer]);
      const {
        signature = sign(decoded.getSignData()),
        id = decoded.getRequestId(),
        pubKey = publicKey,
      } = reply(decoded);
      const response = new CosmosSignature(signature, id, pubKey).toUR();
      return { type: response.type, cbor: response.cbor.toString("hex") };
    },
  };
}

it("signs exact normalized edited Amino memo bytes using real URs", async () => {
  const options = transport((decoded) => {
    expect(decoded.getDataype()).toBe(SignDataType.amino);
    expect(decoded.getSignData()).toEqual(aminoBytes);
    return {};
  });
  await expect(handleCosmosPreSign(request, wrapper, options)).resolves.toEqual(
    sign(aminoBytes)
  );
});

it("signs an ADR-36 payload without adding a memo or fee", async () => {
  const doc = makeADR36AminoSignDoc(signer, "public ADR-36 <message>");
  const bytes = Buffer.from(serializeSignDoc(doc));
  const options = transport((decoded) => {
    expect(decoded.getDataype()).toBe(SignDataType.amino);
    expect(decoded.getSignData()).toEqual(bytes);
    return {};
  });
  await expect(
    handleCosmosPreSign(request, SignDocWrapper.fromAminoSignDoc(doc), options)
  ).resolves.toEqual(sign(bytes));
});

it("signs the exact Direct protobuf bytes using real URs", async () => {
  const direct = SignDocWrapper.fromDirectSignDoc({
    chainId: amino.chain_id,
    accountNumber: "1",
    authInfoBytes: Uint8Array.of(0x18, 0x05),
    bodyBytes: Uint8Array.of(0x12, 0x01, 0x3c),
  });
  const bytes = Buffer.from(direct.protoSignDoc.toBytes());
  const options = transport((decoded) => {
    expect(decoded.getDataype()).toBe(SignDataType.direct);
    expect(decoded.getSignData()).toEqual(bytes);
    return {};
  });
  await expect(handleCosmosPreSign(request, direct, options)).resolves.toEqual(
    sign(bytes)
  );
});

it.each([
  [
    "different payload with matching response key and UUID",
    { signature: sign(Buffer.from("foreign")) },
    "Invalid signature",
  ],
  [
    "wrong response public key",
    { pubKey: Buffer.alloc(33, 7) },
    "Invalid public key",
  ],
  [
    "invalid compact signature width",
    { signature: Buffer.alloc(63) },
    "Invalid signature",
  ],
])("rejects %s", async (_name, response, message) => {
  await expect(
    handleCosmosPreSign(
      request,
      wrapper,
      transport(() => response)
    )
  ).rejects.toThrow(message);
});

it("rejects a displayed signer address that doesn't belong to the request key", async () => {
  const wrongSigner = new Bech32Address(Buffer.alloc(20, 5)).toBech32("cosmos");
  const options = { scanQRCode: jest.fn() };
  await expect(
    handleCosmosPreSign(
      { ...request, data: { ...request.data, signer: wrongSigner } },
      wrapper,
      options
    )
  ).rejects.toThrow("Invalid signer");
  expect(options.scanQRCode).not.toHaveBeenCalled();
});

it("rejects a stale UR on retry after cancellation and accepts a fresh response", async () => {
  let cancelledId: Buffer | undefined;
  await expect(
    handleCosmosPreSign(
      request,
      wrapper,
      transport((decoded) => {
        cancelledId = decoded.getRequestId();
        throw new Error("cancelled");
      })
    )
  ).rejects.toThrow("cancelled");
  expect(cancelledId).toHaveLength(16);

  await expect(
    handleCosmosPreSign(
      request,
      wrapper,
      transport((decoded) => {
        expect(decoded.getRequestId()).not.toEqual(cancelledId);
        return { id: cancelledId };
      })
    )
  ).rejects.toThrow("Invalid request id");
  await expect(
    handleCosmosPreSign(request, wrapper, transport())
  ).resolves.toEqual(sign(aminoBytes));
});
