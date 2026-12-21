import {
  Window as FetchBrowserWalletWindow,
} from "@fetchai/wallet-types";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-empty-interface
  interface Window extends FetchBrowserWalletWindow {}
}
