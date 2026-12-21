import type { Cardano, ChainHistoryProvider } from "@cardano-sdk/core";
import { loadWalletSdk } from "../../sdk-loader";

export type TxInput = Pick<Cardano.HydratedTxIn, "index" | "txId"> & {
  value?: Cardano.Value;
  address?: Cardano.PaymentAddress;
};
export async function getTxInputsValueAndAddress(
  inputs: Cardano.TxIn[],
  chainHistoryProvider: ChainHistoryProvider,
  wallet: any
): Promise<TxInput[]> {
  const { createWalletUtil } = await loadWalletSdk();
  const util = createWalletUtil({
    utxo: wallet.utxo,
    transactions: wallet.transactions,
    protocolParameters$: wallet.protocolParameters$,
    chainHistoryProvider,
  });
  const resolved: TxInput[] = [];
  for (const input of inputs) {
    const output = await util.resolveInput(input);
    if (output)
      resolved.push({ ...input, address: output.address, value: output.value });
  }
  return resolved;
}
