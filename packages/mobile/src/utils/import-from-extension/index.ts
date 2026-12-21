import {
  AddressBookConfigMap,
  AddressBookData,
  RegisterConfig,
} from "@keplr-wallet/hooks";
import WalletConnect from "@walletconnect/client";
import AES, { Counter } from "aes-js";
import { Buffer } from "buffer/";
import { ExportKeyRingData } from "@keplr-wallet/background";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import { Hash } from "@keplr-wallet/crypto";

export interface QRCodeSharedData {
  // The uri for the wallet connect
  wcURI: string;
  // The temporary password for encrypt/descrypt the key datas.
  // This must not be shared the other than the extension and mobile.
  sharedPassword: string;
}

export interface WCExportKeyRingDatasResponse {
  encrypted: {
    // ExportKeyRingData[]
    // Json format and hex encoded
    ciphertext: string;
    // Hex encoded
    iv: string;
  };
  addressBooks: { [chainId: string]: AddressBookData[] | undefined };
}

export interface DirectExportFrame {
  type: "fetch-direct-export";
  total: number;
  index: number;
  key?: string;
  iv?: string;
  data: string;
}

interface DirectExportPayload {
  keyRingDatas: ExportKeyRingData[];
  addressBooks: { [chainId: string]: AddressBookData[] | undefined };
}

// Module-level state for accumulating animated QR frames across scans
let directExportSession: {
  key: string;
  iv: string;
  total: number;
  chunks: Map<number, string>;
} | null = null;

export function parseQRCodeDataForImportFromExtension(
  data: string
): QRCodeSharedData | DirectExportFrame {
  const parsed = JSON.parse(data);
  if (parsed.type === "fetch-direct-export") {
    return parsed as DirectExportFrame;
  }
  const sharedData = parsed as QRCodeSharedData;
  if (!sharedData.wcURI || !sharedData.sharedPassword) {
    throw new Error("Invalid qr code");
  }
  return sharedData;
}

export async function importFromExtension(
  sharedData: QRCodeSharedData | DirectExportFrame,
  chainIdsForAddressBook: string[]
): Promise<{
  KeyRingDatas: ExportKeyRingData[];
  addressBooks: { [chainId: string]: AddressBookData[] | undefined };
}> {
  if ("type" in sharedData && sharedData.type === "fetch-direct-export") {
    return handleDirectExportFrame(sharedData);
  }

  const wcSharedData = sharedData as QRCodeSharedData;
  const connector = new WalletConnect({
    uri: wcSharedData.wcURI,
  });

  if (connector.connected) {
    await connector.killSession();
  }

  await new Promise<void>((resolve, reject) => {
    connector.on("session_request", (error) => {
      if (error) {
        reject(error);
      } else {
        connector.approveSession({ accounts: [], chainId: 77777 });

        resolve();
      }
    });
  });

  const result = (
    await connector.sendCustomRequest({
      id: Math.floor(Math.random() * 100000),
      method: "keplr_request_export_keyring_datas_wallet_connect_v1",
      params: [
        {
          addressBookChainIds: chainIdsForAddressBook,
        },
      ],
    })
  )[0] as WCExportKeyRingDatasResponse;

  const counter = new Counter(0);
  counter.setBytes(Buffer.from(result.encrypted.iv, "hex"));
  const aesCtr = new AES.ModeOfOperation.ctr(
    Buffer.from(wcSharedData.sharedPassword, "hex"),
    counter
  );

  const decrypted = aesCtr.decrypt(
    Buffer.from(result.encrypted.ciphertext, "hex")
  );

  const exportedKeyRingDatas = JSON.parse(
    Buffer.from(decrypted).toString()
  ) as ExportKeyRingData[];

  return {
    KeyRingDatas: supportedExportedWallets(exportedKeyRingDatas),
    addressBooks: result.addressBooks,
  };
}

function handleDirectExportFrame(frame: DirectExportFrame): Promise<{
  KeyRingDatas: ExportKeyRingData[];
  addressBooks: { [chainId: string]: AddressBookData[] | undefined };
}> {
  if (frame.index === 0) {
    if (!frame.key || !frame.iv) {
      throw new Error("Invalid QR: frame 0 missing key/iv");
    }
    // Only start a new session if IV differs (i.e. a new export was initiated)
    if (!directExportSession || directExportSession.iv !== frame.iv) {
      directExportSession = {
        key: frame.key,
        iv: frame.iv,
        total: frame.total,
        chunks: new Map(),
      };
    }
  }

  if (!directExportSession) {
    throw new Error("Waiting for QR frame 0 — keep scanning");
  }

  directExportSession.chunks.set(frame.index, frame.data);

  if (directExportSession.chunks.size < directExportSession.total) {
    throw new Error(
      `Scanning QR: ${directExportSession.chunks.size}/${directExportSession.total} frames collected`
    );
  }

  // All chunks received — assemble ciphertext and decrypt
  const session = directExportSession;
  directExportSession = null;

  const ciphertext = Array.from(
    { length: session.total },
    (_, i) => session.chunks.get(i) ?? ""
  ).join("");

  const counter = new Counter(0);
  counter.setBytes(Buffer.from(session.iv, "hex"));
  const aesCtr = new AES.ModeOfOperation.ctr(
    Buffer.from(session.key, "hex"),
    counter
  );

  const decrypted = aesCtr.decrypt(Buffer.from(ciphertext, "hex"));
  const payload = JSON.parse(
    Buffer.from(decrypted).toString()
  ) as DirectExportPayload;

  return Promise.resolve({
    KeyRingDatas: supportedExportedWallets(payload.keyRingDatas),
    addressBooks: payload.addressBooks,
  });
}

function supportedExportedWallets(
  wallets: ExportKeyRingData[]
): ExportKeyRingData[] {
  if (!Array.isArray(wallets)) throw new Error("Invalid wallet export");
  return wallets.filter(
    (wallet) => wallet?.type === "mnemonic" || wallet?.type === "privateKey"
  );
}

function sortedObject(obj: any): any {
  if (typeof obj !== "object" || obj === null) {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(sortedObject);
  }
  const sortedKeys = Object.keys(obj).sort();
  const result: Record<string, any> = {};
  sortedKeys.forEach((key) => {
    result[key] = sortedObject(obj[key]);
  });
  return result;
}

function sortedJsonStringify(obj: any): string {
  return JSON.stringify(sortedObject(obj));
}

export async function registerExportedAddressBooks(
  addressBookConfigMap: AddressBookConfigMap,
  addressBooks: {
    [chainId: string]: AddressBookData[] | undefined;
  }
) {
  for (const chainId of Object.keys(addressBooks)) {
    const addressBook = addressBooks[chainId];
    if (!addressBook) continue;

    const addressBookConfig =
      addressBookConfigMap.getAddressBookConfig(chainId);

    await addressBookConfig.waitLoaded();

    // Prevent importing if the data is already imported.
    const duplicationCheck = new Map<string, boolean>();

    for (const addressBookData of addressBookConfig.addressBookDatas) {
      duplicationCheck.set(sortedJsonStringify(addressBookData), true);
    }

    for (const addressBookData of addressBook) {
      const key = sortedJsonStringify(addressBookData);
      if (!duplicationCheck.get(key)) {
        addressBookConfig.addAddressBook(addressBookData);
        duplicationCheck.set(key, true);
      }
    }
  }
}

export async function registerExportedKeyRingDatas(
  keyRingStore: KeyRingStore,
  registerConfig: RegisterConfig,
  exportKeyRingDatas: ExportKeyRingData[],
  password: string
) {
  // Prevent importing if the data is already imported.
  const duplicationCheck = new Map<string, boolean>();

  // KeyRing Store would be restored when init.
  // So, there is no need to wait.
  // In fact, at this point, restore is complete.
  // Keyring projection: the per-wallet creation meta is published on
  // `keyInfo.insensitive["keyRingMeta"]` (see KeyRingService.newKeyRing /
  // changeKeyRingName), which replaces the removed `multiKeyStoreInfo` list.
  for (const keyInfo of keyRingStore.keyInfos) {
    const keyRingMeta = keyInfo.insensitive?.["keyRingMeta"] as
      | Record<string, unknown>
      | undefined;
    const duplicationCheckKey =
      keyRingMeta?.["exportKeyRingDataDuplicationCheckKey"];

    if (typeof duplicationCheckKey === "string" && duplicationCheckKey) {
      duplicationCheck.set(duplicationCheckKey, true);
    }
  }

  for (const exportKeyRingData of exportKeyRingDatas) {
    // Below date will be added to the key store's meta.
    // This data is used to distinguish that the key store is imported from the extension and it is not duplicated.
    const exportKeyRingDataDuplicationCheckKey = Buffer.from(
      Hash.sha256(Buffer.from(sortedJsonStringify(exportKeyRingData))).slice(
        0,
        8
      )
    ).toString("hex");

    if (duplicationCheck.get(exportKeyRingDataDuplicationCheckKey)) {
      continue;
    }

    const name = exportKeyRingData.meta["name"] || "ASI Alliance Account";
    if (exportKeyRingData.type === "mnemonic") {
      await registerConfig.createMnemonic(
        name,
        exportKeyRingData.key,
        password,
        exportKeyRingData.bip44HDPath,
        {
          exportKeyRingDataDuplicationCheckKey,
        }
      );
      duplicationCheck.set(exportKeyRingDataDuplicationCheckKey, true);

      /*
        Due to the current structure, it is slightly difficult to set the coin type for each account, so we omit it for now.
        This is not a big problem because users can choose their account from the coin types anyway.
        (On the store the coin-type setter is `finalizeKeyCoinType(vaultId, chainId, coinType)`,
        which needs the vault id returned by the creation above.)
      */
    }

    if (exportKeyRingData.type === "privateKey") {
      await registerConfig.createPrivateKey(
        name,
        Buffer.from(exportKeyRingData.key, "hex"),
        password,
        {
          ...exportKeyRingData.meta,
          exportKeyRingDataDuplicationCheckKey,
        }
      );
      duplicationCheck.set(exportKeyRingDataDuplicationCheckKey, true);
    }
  }
}
