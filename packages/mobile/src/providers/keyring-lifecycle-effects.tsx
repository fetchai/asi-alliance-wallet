import { FunctionComponent, useEffect } from "react";
import { observer } from "mobx-react-lite";
import { WalletStatus } from "@keplr-wallet/stores";
import { useStore } from "stores/index";

/**
 * After unlock only (extension StateRenderer subset):
 * - refresh chain infos / enabled identifiers
 * - warm current + enabled chain accounts once
 *
 * Do NOT call GetChainInfos while locked — that message runs
 * ensureUnlockInteractive() and waits on an unlock approval, which can
 * deadlock under the launch cover.
 */
export const KeyRingLifecycleEffects: FunctionComponent = observer(() => {
  const { keyRingStore, chainStore, accountStore } = useStore();
  const vaultId = keyRingStore.selectedKeyInfo?.id;
  const keyRingStatus = keyRingStore.status;

  useEffect(() => {
    if (keyRingStatus !== "unlocked" || !vaultId) return;

    let cancelled = false;
    const refresh = async () => {
      await chainStore.syncNetworkProjection();
      if (cancelled) return;
      await chainStore.refreshVaultNetworks(vaultId);
      if (cancelled) return;
      const warm = (chainId: string) => {
        const account = accountStore.getAccount(chainId);
        if (account.walletStatus === WalletStatus.NotInit) account.init();
      };
      warm(chainStore.current.chainId);
      for (const chainInfo of chainStore.chainInfosInUI) {
        if (
          chainInfo.chainId !== chainStore.current.chainId &&
          !chainInfo.hideInUI &&
          !chainInfo.chainId.startsWith("eip155:")
        ) {
          warm(chainInfo.chainId);
        }
      }
      await chainStore.tryUpdateEnabledChainInfos();
    };
    void refresh().catch((error) => {
      if (!cancelled) console.warn("Failed to refresh mobile networks", error);
    });
    return () => {
      cancelled = true;
    };
  }, [keyRingStatus, vaultId, chainStore, accountStore]);

  return null;
});
