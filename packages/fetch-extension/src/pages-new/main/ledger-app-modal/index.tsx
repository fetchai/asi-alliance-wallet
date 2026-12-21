import React, {
  FunctionComponent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Modal, ModalBody } from "reactstrap";
import { ButtonV2 } from "@components-v2/buttons/button";
import style from "./ledger-app-modal.module.scss";
import { observer } from "mobx-react-lite";
import { reaction } from "mobx";
import { useStore } from "../../../stores";
import { KeyRingService } from "@keplr-wallet/background";
import { resolveRegisteredChainFamily } from "@keplr-wallet/common";
import { dispatchGlobalEventExceptSelf } from "@utils/global-events";
import { getRejectionMessage, isKeyRingRejection } from "@utils/rejection";
import { useNotification } from "@components/notification";

export const LedgerAppModal: FunctionComponent = observer(() => {
  const { chainStore, accountStore, keyRingStore } = useStore();
  const accountInfo = accountStore.getAccount(chainStore.current.chainId);
  const notification = useNotification();

  // [prev, current]
  const [prevChainId, setPrevChainId] = useState<[string | undefined, string]>(
    () => [undefined, chainStore.current.chainId]
  );
  useEffect(() => {
    setPrevChainId((state) => {
      if (state[1] !== chainStore.current.chainId) {
        return [state[1], chainStore.current.chainId];
      } else {
        return [state[0], state[1]];
      }
    });
  }, [chainStore, chainStore.current.chainId]);

  const [isLoading, setIsLoading] = useState(false);
  const connectAttempt = useRef<(() => void) | undefined>();
  const eligibleNetwork = (chainId: string) =>
    KeyRingService.isEthereumLedgerNetwork(
      resolveRegisteredChainFamily(chainId, chainStore.modularChainInfos)
    );
  const isOpen =
    keyRingStore.status === "unlocked" &&
    keyRingStore.selectedKeyInfo?.type === "ledger" &&
    chainStore.current.chainId === chainStore.selectionSnapshot.chainId &&
    eligibleNetwork(chainStore.current.chainId) &&
    isKeyRingRejection(accountInfo.rejectionReason, 901);

  useLayoutEffect(() => () => connectAttempt.current?.(), []);

  useEffect(() => {
    if (!isOpen) {
      setIsLoading(false);
    }
  }, [isOpen]);

  return (
    <Modal
      isOpen={isOpen}
      centered
      backdropClassName={style["ledgerModalBackdrop"]}
    >
      <ModalBody className={style["ledgerModalBody"]}>
        <div className={style["title"]}>Please Connect your Ledger device</div>
        <div className={style["paragraph"]}>
          For making address of {chainStore.current.chainName}, you need to
          connect your Ledger device through Ethereum app
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            gap: "5px",
          }}
        >
          <ButtonV2
            text="Cancel"
            styleProps={{
              padding: "12px",
              height: "50px",
            }}
            disabled={isLoading}
            onClick={async (e: React.MouseEvent) => {
              e.preventDefault();

              const target =
                prevChainId[0] ?? chainStore.chainInfos[0]?.chainId;
              if (!target) return;

              setIsLoading(true);
              try {
                await chainStore.selectChain(
                  target,
                  chainStore.selectionSnapshot
                );
              } catch {
                notification.push({
                  type: "warning",
                  placement: "top-center",
                  duration: 5,
                  content: "Could not switch networks. Please try again.",
                  canDelete: true,
                  transition: { duration: 0.25 },
                });
              } finally {
                setIsLoading(false);
              }
            }}
          />
          <ButtonV2
            variant="dark"
            text={isLoading ? "Connecting..." : "Connect"}
            styleProps={{
              padding: "12px",
              height: "50px",
              margin: 0,
              color: "#FFFFFF",
            }}
            disabled={isLoading}
            dataLoading={isLoading}
            onClick={async () => {
              const vaultId = keyRingStore.selectedKeyInfo?.id;
              const selection = chainStore.selectionSnapshot;
              if (
                !isOpen ||
                !vaultId ||
                accountInfo !== accountStore.getAccount(selection.chainId) ||
                connectAttempt.current
              ) {
                return;
              }

              const isCurrent = () =>
                keyRingStore.status === "unlocked" &&
                keyRingStore.selectedKeyInfo?.id === vaultId &&
                chainStore.selectionSnapshot.chainId === selection.chainId &&
                chainStore.selectionSnapshot.revision === selection.revision &&
                eligibleNetwork(selection.chainId);
              if (!isCurrent()) return;

              let revoked = false;
              const stop = () => {
                revoked = true;
                dispose();
                if (connectAttempt.current === stop)
                  connectAttempt.current = undefined;
              };
              const dispose = reaction(isCurrent, (current) => {
                if (!current) {
                  stop();
                  setIsLoading(false);
                }
              });
              connectAttempt.current = stop;
              setIsLoading(true);

              try {
                await keyRingStore.initializeEthereumLedgerKey(
                  vaultId,
                  selection
                );
                if (revoked || !isCurrent()) return;
                dispatchGlobalEventExceptSelf(
                  "keplr_ledger_app_connected",
                  vaultId
                );
                accountInfo.disconnect();
                await accountInfo.init();
              } catch (e) {
                if (revoked || !isCurrent()) return;
                const message =
                  getRejectionMessage(e) ||
                  (e instanceof Error ? e.message : "") ||
                  "Failed to connect Ledger. Open the Ethereum app and try again.";
                notification.push({
                  type: "warning",
                  placement: "top-center",
                  duration: 5,
                  content: message,
                  canDelete: true,
                  transition: {
                    duration: 0.25,
                  },
                });
              } finally {
                if (!revoked) {
                  stop();
                  setIsLoading(false);
                }
              }
            }}
          />
        </div>
      </ModalBody>
    </Modal>
  );
});
