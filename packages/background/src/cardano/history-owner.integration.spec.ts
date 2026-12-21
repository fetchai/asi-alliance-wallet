import { createRequire } from "module";
import { CardanoOutgoingJournal } from "./outgoing-journal";
import path from "path";
const req = createRequire(
  path.resolve(__dirname, "../../../fetch-extension/package.json")
);
const api: typeof import("../index") = req("@keplr-wallet/background");
const fixture = req(
  path.resolve(__dirname, "../../test/cardano-transaction-fixture.cjs")
);
const words = "abandon ".repeat(23) + "art";
test.each([false, true])(
  "actual approved SDK unknown=%s survives detach/account/fullchainABA/lock/restart/reconcile with one submit",
  async (unknownSubmit) => {
    const http = fixture.installHttp({ acceptSubmit: true, unknownSubmit });
    try {
      const f = await fixture.unlocked();
      await f.root.cardanoService.ensureReady();
      const manager = f.root.cardanoService.getManager(),
        to = (await manager.getAddresses())[0].address;
      const draft = await f.send(
        new api.BuildSendAdaTxDraftMsg(
          to,
          "2000000",
          "public captured producer",
          "cardano-preview"
        )
      );
      const approval = await f.send(
        new api.RequestSendAdaTxDraftApprovalMsg(
          draft.draftId,
          "cardano-preview"
        )
      );
      const confirmation = await f
        .send(
          new api.ConfirmSendAdaTxDraftMsg(
            approval.approvalId,
            approval.summaryHash,
            approval.payloadHash,
            fixture.password,
            "cardano-preview"
          )
        )
        .then(
          (value: any) => ({ value }),
          (error: Error) => ({ error })
        );
      if (unknownSubmit)
        expect(String(confirmation.error)).toContain("UNKNOWN");
      else expect(confirmation.value.status).toBe("accepted");
      const oracle = req(
        path.resolve(__dirname, "../../test/cardano-transaction-oracle.cjs")
      ).inspectSigned(http.calls.find((c: any) => c.cbor).cbor);
      const records = await new CardanoOutgoingJournal(
        f.stores.get("cardano.outgoing.v1")
      ).scan();
      const captured = records.find(
        (record) => record.intent.txId === oracle.txId
      );
      expect(captured).toBeDefined();
      const receipt = { txId: captured!.intent.txId, status: captured!.status };
      expect(receipt.status).toBe(unknownSubmit ? "unknown" : "accepted");
      expect(oracle.txId).toBe(receipt.txId);
      expect(http.posts).toEqual(["tx/submit"]);
      const read = () =>
        f.send(new api.GetCardanoTxHistoryMsg("cardano-preview", false));
      expect(
        (await read()).items.find((i: any) => i.id === receipt.txId)
      ).toMatchObject({ amount: "2000000", receiptStatus: receipt.status });
      expect(
        f.root.cardanoService.disposeRuntimeIfInstance(
          manager.getRuntimeInstanceId()
        )
      ).toBe(true);
      const calls = http.calls.length;
      expect((await read()).items[0].id).toBe(receipt.txId);
      expect(http.calls).toHaveLength(calls);
      const b = await f.send(
        new api.NewMnemonicKeyMsg(
          words,
          { account: 1, change: 0, addressIndex: 0 },
          "public account B",
          fixture.password
        )
      );
      expect(b.vaultId).not.toBe(f.id);
      expect((await read()).items).toEqual([]);
      await f.root.chainsService.selectChainWithAck("cardano-preprod");
      expect(
        (await f.send(new api.GetCardanoTxHistoryMsg("cardano-preprod", false)))
          .items
      ).toEqual([]);
      await f.root.chainsService.selectChainWithAck("cardano-preview");
      await f.send(new api.SelectKeyRingMsg(f.id));
      expect((await read()).items[0].id).toBe(receipt.txId);
      await f.send(new api.LockKeyRingMsg());
      await expect(read()).rejects.toThrow();
      await f.send(new api.UnlockKeyRingMsg(fixture.password));
      expect((await read()).items[0].id).toBe(receipt.txId);
      f.root.dispose();
      f.root.phishingListService.stop();
      f.router.unlisten();
      const r = await fixture.setup({ sharedStores: f.stores });
      await r.ready;
      await r.send(new api.UnlockKeyRingMsg(fixture.password));
      expect(r.root.cardanoService.getManager()).toBeUndefined();
      const restored = await r.send(
        new api.GetCardanoTxHistoryMsg("cardano-preview", false)
      );
      expect(
        restored.items.find((i: any) => i.id === receipt.txId)
      ).toMatchObject({ amount: "2000000", receiptStatus: receipt.status });
      await r.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
      expect(http.posts).toEqual(["tx/submit"]);
      await r.send(new api.DeleteKeyRingMsg(f.id, fixture.password));
      const privateRead = await r
        .send(new api.GetCardanoTxHistoryMsg("cardano-preview", false))
        .then(
          (x: any) => x.items,
          () => []
        );
      expect(
        privateRead.find((i: any) => i.id === receipt.txId)
      ).toBeUndefined();
      expect(http.posts).toEqual(["tx/submit"]);
    } finally {
      await http.cleanup();
      await new Promise((r) => setTimeout(r, 250));
    }
  },
  30000
);

test.each(["full-chain-ABA", "delete"])(
  "actual delayed HTTP %s retires read before persistence",
  async (mode) => {
    const http = fixture.installHttp();
    try {
      const f = await fixture.unlocked();
      const financial = await f.send(
        new api.GetCardanoFinancialSnapshotMsg("cardano-preview")
      );
      const gate = http.pauseAt(
        "addresses/" + financial.address + "/transactions"
      );
      const persist = jest.spyOn(f.stores.get("cardano.history.v4"), "set");
      const pending = f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
      const outcome = pending.then(
        () => "published",
        () => "revoked"
      );
      await gate.entered;
      if (mode === "delete")
        await f.send(new api.DeleteKeyRingMsg(f.id, fixture.password));
      else {
        await f.root.chainsService.selectChainWithAck("cardano-preprod");
        await f.root.chainsService.selectChainWithAck("cardano-preview");
      }
      gate.release();
      expect(await outcome).toBe("revoked");
      await new Promise((r) => setTimeout(r, 50));
      expect(persist).not.toHaveBeenCalled();
      persist.mockRestore();
      expect(http.posts).toEqual([]);
    } finally {
      await http.cleanup();
      await new Promise((r) => setTimeout(r, 250));
    }
  },
  30000
);
