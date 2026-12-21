import type { WalletAddressRow } from "./address-cache-store";
export function resolveWalletPickerItemState(
  row: WalletAddressRow | undefined
): {
  text: string;
  clickable: boolean;
  loading: boolean;
} {
  if (!row || row.state === "loading")
    return { text: "Loading address", clickable: false, loading: true };
  if (row.state === "unsupported")
    return {
      text: "Unavailable for this network",
      clickable: false,
      loading: false,
    };
  if (row.state === "ready")
    return { text: row.address, clickable: true, loading: false };
  return {
    text: row.address
      ? `${row.address} (refresh failed)`
      : "Address unavailable",
    clickable: false,
    loading: false,
  };
}
