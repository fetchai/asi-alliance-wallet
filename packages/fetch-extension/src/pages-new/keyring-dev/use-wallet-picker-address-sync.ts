import { AddressCacheSyncManager } from "../../stores/address-cache-sync-manager";
/** The RootStore owns observation and cancellation; components share its projection. */
export function useWalletPickerAddressSync(manager: AddressCacheSyncManager) {
  return {
    rowsById: manager.rows,
    isLoadingAddresses: manager.loading,
    canRetry: manager.canRetry,
    retry: () => manager.retry(),
  };
}
