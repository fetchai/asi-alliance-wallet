import TransportBLE from "@ledgerhq/react-native-hw-transport-ble";
import { readFileSync } from "fs";
import { resolve } from "path";
import { Ledger, LedgerApp } from "@keplr-wallet/background";
import { serializeSignDoc, SignDocWrapper } from "@keplr-wallet/cosmos";
import {
  ErrCodeAppNotInitialised,
  ErrFailedInit,
  ErrModuleLedgerSign,
} from "@keplr-wallet/background/build/ledger/types";
import { KeplrError } from "@keplr-wallet/router";
import {
  getLastUsedLedgerDeviceId,
  setLastUsedLedgerDeviceId,
} from "../../utils/ledger";
import {
  commitSelectedLedgerDevice,
  getCosmosLedgerPublicKey,
  LedgerPairingCancelled,
  signWithCosmosLedger,
} from "./ledger-sign";
import {
  approveCapturedSignRequest,
  captureRequestedOwner,
  prepareSignRequest,
  SignWaitingRequest,
} from "./sign-approval-binding";

jest.mock("@ledgerhq/react-native-hw-transport-ble", () => ({
  open: jest.fn(),
  disconnect: jest.fn(),
}));
jest.mock("@keplr-wallet/background", () => ({
  Ledger: { init: jest.fn() },
  LedgerApp: { Cosmos: "Cosmos" },
}));
jest.mock("../../utils/ledger", () => ({
  getLastUsedLedgerDeviceId: jest.fn(),
  setLastUsedLedgerDeviceId: jest.fn(),
}));

const path = { account: 4, change: 0, addressIndex: 2 };
const pubKey = Uint8Array.of(2, 1, 2, 3);
const signature = new Uint8Array(64).fill(3);
const wrapper = SignDocWrapper.fromAminoSignDoc({
  chain_id: "fetchhub-4",
  account_number: "1",
  sequence: "2",
  fee: { amount: [], gas: "80000" },
  msgs: [],
  memo: "hardware fixture",
});

describe("mobile Cosmos Ledger BLE adapter", () => {
  const device = {
    getPublicKey: jest.fn<Promise<Uint8Array>, unknown[]>(),
    sign: jest.fn<Promise<Uint8Array>, unknown[]>(),
    close: jest.fn<Promise<void>, []>(),
  };

  beforeEach(() => {
    jest.resetAllMocks();
    device.getPublicKey.mockResolvedValue(pubKey);
    device.sign.mockResolvedValue(signature);
    device.close.mockResolvedValue(undefined);
    jest.mocked(getLastUsedLedgerDeviceId).mockResolvedValue("previous-device");
    jest.mocked(TransportBLE.disconnect).mockResolvedValue(undefined);
    jest.mocked(Ledger.init).mockImplementation(async (open) => {
      try {
        await open();
      } catch {
        throw new KeplrError(ErrModuleLedgerSign, ErrFailedInit);
      }
      return device as unknown as Ledger;
    });
  });

  it("retrieves the registration public key from the selected device and closes it", async () => {
    await expect(getCosmosLedgerPublicKey("new-device", path)).resolves.toEqual(
      pubKey
    );
    expect(TransportBLE.open).toHaveBeenCalledWith("new-device");
    expect(device.getPublicKey).toHaveBeenCalledWith(LedgerApp.Cosmos, path);
    expect(device.close).toHaveBeenCalledTimes(1);
  });

  it("ignores a competing device and prevents a canceled attempt from creating a vault", async () => {
    const attempt = { id: 1, path, started: false, committing: false };
    let active = true;
    const current = () => active;
    const create = jest.fn(async () => undefined);
    let resolveKey = (_key: Uint8Array) => undefined as void;
    device.getPublicKey.mockReturnValueOnce(
      new Promise<Uint8Array>((resolve) => {
        resolveKey = resolve;
      })
    );
    const pending = commitSelectedLedgerDevice(
      "first",
      attempt.id,
      attempt,
      current,
      create
    );
    await expect(
      commitSelectedLedgerDevice("second", attempt.id, attempt, current, create)
    ).resolves.toBe(false);
    active = false;
    resolveKey(pubKey);
    await expect(pending).resolves.toBe(false);
    expect(TransportBLE.open).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(attempt.committing).toBe(false);
  });

  it("does not let a callback from a dismissed selector adopt its replacement attempt", async () => {
    const oldRenderId = 1;
    const active = { id: 2, path, started: false, committing: false };
    const create = jest.fn(async () => undefined);
    await expect(
      commitSelectedLedgerDevice(
        "old-device",
        oldRenderId,
        active,
        () => true,
        create
      )
    ).resolves.toBe(false);
    expect(TransportBLE.open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(active.started).toBe(false);
    await expect(
      commitSelectedLedgerDevice(
        "new-device",
        active.id,
        active,
        () => true,
        create
      )
    ).resolves.toBe(true);
    expect(TransportBLE.open).toHaveBeenCalledWith("new-device");
    expect(create).toHaveBeenCalledWith(pubKey);
  });

  it("checks the selector's render ID before entering the screen cleanup scope", () => {
    const source = readFileSync(
      resolve(__dirname, "../../screens/register/ledger/index.tsx"),
      "utf8"
    );
    expect(source).toMatch(
      /const current = attempt\.current;\s*if \(!current \|\| current\.id !== attemptId \|\| current\.started\) return;\s*try/
    );
    expect(source).toContain(
      "onLedgerDeviceSelected(ledgerModalAttemptId, deviceId)"
    );
  });

  function approval() {
    const store = {
      waitingData: {
        id: "displayed",
        isInternal: false,
        data: {
          chainId: wrapper.chainId,
          origin: "https://example.com",
          signer: "fetch1signer",
          keyType: "ledger",
          keyInsensitive: { bip44Path: path },
          pubKey,
          mode: "amino",
          signDocWrapper: wrapper,
        },
      } satisfies SignWaitingRequest,
      approveWithProceedNext: jest.fn(async () => undefined),
      rejectWithProceedNext: jest.fn(async () => undefined),
    };
    const owner = { selectedKeyInfo: { id: "owner" }, status: "unlocked" };
    const request = prepareSignRequest(
      [{ chainId: wrapper.chainId }],
      store.waitingData
    );
    const validateOwner = captureRequestedOwner(owner);
    const select = jest.fn<Promise<string | undefined>, []>();
    const start = () =>
      approveCapturedSignRequest(
        store,
        request,
        wrapper,
        validateOwner,
        undefined,
        (doc, key, validate) => signWithCosmosLedger(doc, key, validate, select)
      );
    return { store, owner, start, select };
  }

  it("checks the remembered device and approves the exact Cosmos document once", async () => {
    const { store, start, select } = approval();
    await start();
    expect(TransportBLE.open).toHaveBeenCalledWith("previous-device");
    expect(TransportBLE.open).toHaveBeenCalledTimes(1);
    expect(device.getPublicKey).toHaveBeenCalledWith(LedgerApp.Cosmos, path);
    expect(device.getPublicKey).toHaveBeenCalledTimes(1);
    expect(device.sign).toHaveBeenCalledWith(
      path,
      serializeSignDoc(wrapper.aminoSignDoc)
    );
    expect(device.sign).toHaveBeenCalledTimes(1);
    expect(device.close).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    expect(setLastUsedLedgerDeviceId).not.toHaveBeenCalled();
    expect(store.approveWithProceedNext).toHaveBeenCalledTimes(1);
    expect(store.approveWithProceedNext).toHaveBeenCalledWith(
      "displayed",
      wrapper,
      signature,
      expect.any(Function),
      expect.any(Object)
    );
  });

  it.each(["missing", "stale"])(
    "recovers %s pairing after selecting and verifying the Ledger",
    async (pairing) => {
      const { store, start, select } = approval();
      if (pairing === "missing") {
        jest.mocked(getLastUsedLedgerDeviceId).mockResolvedValue(undefined);
      } else {
        jest
          .mocked(TransportBLE.open)
          .mockRejectedValueOnce(new Error("BLE stale"));
      }
      select.mockResolvedValue("new-device");
      await start();
      expect(jest.mocked(TransportBLE.open).mock.calls).toEqual(
        pairing === "missing"
          ? [["new-device"]]
          : [["previous-device"], ["new-device"]]
      );
      expect(jest.mocked(TransportBLE.disconnect).mock.calls).toEqual(
        pairing === "missing" ? [] : [["previous-device"]]
      );
      expect(select).toHaveBeenCalledTimes(1);
      expect(device.getPublicKey).toHaveBeenCalledTimes(1);
      expect(setLastUsedLedgerDeviceId).toHaveBeenCalledTimes(1);
      expect(setLastUsedLedgerDeviceId).toHaveBeenCalledWith("new-device");
      expect(device.getPublicKey.mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(setLastUsedLedgerDeviceId).mock.invocationCallOrder[0]
      );
      expect(device.sign).toHaveBeenCalledTimes(1);
      expect(device.close).toHaveBeenCalledTimes(1);
      expect(store.approveWithProceedNext).toHaveBeenCalledTimes(1);
    }
  );

  it("cancels without rejecting the approval and lets the user retry", async () => {
    jest.mocked(getLastUsedLedgerDeviceId).mockResolvedValue(undefined);
    const { store, start, select } = approval();
    select.mockResolvedValueOnce(undefined).mockResolvedValueOnce("new-device");
    await expect(start()).rejects.toBeInstanceOf(LedgerPairingCancelled);
    expect(TransportBLE.open).not.toHaveBeenCalled();
    expect(device.sign).not.toHaveBeenCalled();
    expect(store.approveWithProceedNext).not.toHaveBeenCalled();
    expect(store.rejectWithProceedNext).not.toHaveBeenCalled();
    await start();
    expect(select).toHaveBeenCalledTimes(2);
    expect(TransportBLE.open).toHaveBeenCalledTimes(1);
    expect(device.sign).toHaveBeenCalledTimes(1);
    expect(store.approveWithProceedNext).toHaveBeenCalledTimes(1);
  });

  it("closes a mismatched selection without remembering, signing, or approving it", async () => {
    jest.mocked(getLastUsedLedgerDeviceId).mockResolvedValue(undefined);
    const { store, start, select } = approval();
    select.mockResolvedValue("wrong-device");
    device.getPublicKey.mockResolvedValue(Uint8Array.of(2, 7, 7, 7));
    await expect(start()).rejects.toMatchObject({
      module: "ledger-sign",
      code: 5,
    });
    expect(select).toHaveBeenCalledTimes(1);
    expect(setLastUsedLedgerDeviceId).not.toHaveBeenCalled();
    expect(device.sign).not.toHaveBeenCalled();
    expect(device.close).toHaveBeenCalledTimes(1);
    expect(store.approveWithProceedNext).not.toHaveBeenCalled();
  });

  it("ignores a selected device if the approval was replaced while pairing", async () => {
    jest.mocked(getLastUsedLedgerDeviceId).mockResolvedValue(undefined);
    const { store, start, select } = approval();
    select.mockImplementation(async () => {
      store.waitingData = { ...store.waitingData, id: "replacement" };
      return "new-device";
    });
    await expect(start()).rejects.toThrow("interaction_replaced");
    expect(TransportBLE.open).not.toHaveBeenCalled();
    expect(device.sign).not.toHaveBeenCalled();
    expect(setLastUsedLedgerDeviceId).not.toHaveBeenCalled();
    expect(store.approveWithProceedNext).not.toHaveBeenCalled();
    expect(store.rejectWithProceedNext).not.toHaveBeenCalled();
  });

  it.each(["approval", "owner"])(
    "prevents signing when the %s changes during the key check",
    async (changed) => {
      jest.mocked(getLastUsedLedgerDeviceId).mockResolvedValue(undefined);
      const { store, owner, start, select } = approval();
      select.mockResolvedValue("new-device");
      device.getPublicKey.mockImplementationOnce(async () => {
        if (changed === "approval") {
          store.waitingData = { ...store.waitingData, id: "replacement" };
        } else {
          owner.selectedKeyInfo = { id: "replacement" };
        }
        return pubKey;
      });
      await expect(start()).rejects.toThrow(
        changed === "approval" ? "interaction_replaced" : "wallet_changed"
      );
      expect(device.getPublicKey).toHaveBeenCalledTimes(1);
      expect(setLastUsedLedgerDeviceId).not.toHaveBeenCalled();
      expect(device.sign).not.toHaveBeenCalled();
      expect(device.close).toHaveBeenCalledTimes(1);
      expect(store.approveWithProceedNext).not.toHaveBeenCalled();
    }
  );

  it("keeps a native app mismatch recoverable on an explicit retry", async () => {
    const { store, start, select } = approval();
    jest
      .mocked(Ledger.init)
      .mockRejectedValueOnce(
        new KeplrError(
          ErrModuleLedgerSign,
          ErrCodeAppNotInitialised,
          "Open Cosmos"
        )
      );
    await expect(start()).rejects.toThrow("Open Cosmos");
    expect(Ledger.init).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    expect(device.sign).not.toHaveBeenCalled();
    expect(store.approveWithProceedNext).not.toHaveBeenCalled();
    await start();
    expect(Ledger.init).toHaveBeenCalledTimes(2);
    expect(device.sign).toHaveBeenCalledTimes(1);
    expect(store.approveWithProceedNext).toHaveBeenCalledTimes(1);
  });

  it.each(["public key APDU", "native signing cancellation", "sign APDU"])(
    "does not replay a %s failure",
    async (failure) => {
      const { store, start, select } = approval();
      const error = new Error(failure);
      if (failure === "public key APDU") {
        device.getPublicKey.mockRejectedValueOnce(error);
      } else {
        device.sign.mockRejectedValueOnce(error);
      }
      await expect(start()).rejects.toBe(error);
      expect(Ledger.init).toHaveBeenCalledTimes(1);
      expect(device.getPublicKey).toHaveBeenCalledTimes(1);
      expect(device.sign).toHaveBeenCalledTimes(
        failure === "public key APDU" ? 0 : 1
      );
      expect(device.close).toHaveBeenCalledTimes(1);
      expect(select).not.toHaveBeenCalled();
      expect(store.approveWithProceedNext).not.toHaveBeenCalled();
      expect(store.rejectWithProceedNext).not.toHaveBeenCalled();
      await start();
      expect(Ledger.init).toHaveBeenCalledTimes(2);
      expect(store.approveWithProceedNext).toHaveBeenCalledTimes(1);
    }
  );
});
