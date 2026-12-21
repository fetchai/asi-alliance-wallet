import { CardanoFinancial } from "./cardano-financial";
import React, { FunctionComponent, useState } from "react";
import { observer } from "mobx-react-lite";
import { useNavigate } from "react-router";
import { HeaderLayout } from "@layouts-v2/header-layout";
import { ChainList } from "@layouts-v2/header/chain-list";
import { ButtonV2 } from "@components-v2/buttons/button";
import { Dropdown } from "@components-v2/dropdown";
import { useStore } from "../../stores";
import { SetKeyRingPage } from "../keyring-dev";
import { YourWallets } from "../contact-book/your-wallets";
import { resolveWalletPickerItemState } from "../../utils/resolve-wallet-picker-item-state";
import { useWalletPickerAddressSync } from "../keyring-dev/use-wallet-picker-address-sync";
import { WalletOptions } from "./wallet-options";
import { CardanoBlockfrostRateLimitBanner } from "../../components-v2/cardano/blockfrost-rate-limit-banner";
import { useCardanoBlockfrostLimit } from "./use-cardano-blockfrost-limit";

/** Public identity only. Cosmos account/auth/query consumers stay in their child. */
export const CardanoIdentity: FunctionComponent = observer(() => {
  const {
    chainStore,
    keyRingStore,
    addressCacheSyncManager,
    cardanoQueriesStore,
  } = useStore();
  const navigate = useNavigate();
  const [networkOpen, setNetworkOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [optionsWalletId, setOptionsWalletId] = useState("");
  const [copyError, setCopyError] = useState("");
  const { rowsById, canRetry, retry } = useWalletPickerAddressSync(
    addressCacheSyncManager
  );
  const selected = keyRingStore.selectedKeyInfo;
  const row = selected ? rowsById[selected.id] : undefined;
  const presentation = resolveWalletPickerItemState(row);
  const limit = useCardanoBlockfrostLimit(
    chainStore.current.chainId,
    keyRingStore.status === "unlocked"
  );
  // Bottom navigation is not rendered on this page, so Send needs its own
  // entry point. Same gate as the Cardano action sheet: an unlocked key ring
  // plus a Cardano financial snapshot. A pending first transaction keeps the
  // snapshot, so the entry stays available; the second-draft ban is enforced
  // in the background, never here.
  const canSend =
    keyRingStore.status === "unlocked" && !!cardanoQueriesStore.snapshot;
  const copyAddress = async (address: string) => {
    try {
      await navigator.clipboard.writeText(address);
      setCopyError("");
    } catch {
      setCopyError("Could not copy address. Please try again.");
    }
  };

  return (
    <HeaderLayout showBottomMenu={false}>
      <CardanoBlockfrostRateLimitBanner presentation={limit} />
      <section aria-label="Cardano wallet identity" style={{ padding: "16px" }}>
        <ButtonV2
          text={chainStore.current.chainName}
          onClick={() => setNetworkOpen(true)}
        />
        <ButtonV2
          text={selected?.name || "Choose wallet"}
          onClick={() => setWalletOpen(true)}
        />
        <h2>Wallet address</h2>
        <p role="status" style={{ overflowWrap: "anywhere" }}>
          {presentation.text}
        </p>
        <ButtonV2
          text="Copy address"
          disabled={!presentation.clickable}
          onClick={() => {
            if (row?.state === "ready") void copyAddress(row.address);
          }}
        />
        {canRetry && (row?.state === "error" || row?.state === "stale") && (
          <ButtonV2 text="Retry addresses" onClick={() => void retry()} />
        )}
        {copyError && <p role="alert">{copyError}</p>}
        <ButtonV2 text="Your wallets" onClick={() => setContactsOpen(true)} />
        <ButtonV2
          text="Manage wallet"
          disabled={!selected}
          onClick={() => {
            setOptionsWalletId(selected?.id || "");
            setOptionsOpen(true);
          }}
        />
        <ButtonV2
          text="Blockfrost API settings"
          onClick={() => navigate("/more/cardano/blockfrost-api")}
        />
      </section>
      <ButtonV2
        text="Send"
        disabled={!canSend}
        onClick={() => {
          if (canSend) navigate("/send");
        }}
      />
      <ButtonV2 text="Activity" onClick={() => navigate("/activity")} />
      <CardanoFinancial store={cardanoQueriesStore} />
      <Dropdown
        isOpen={networkOpen}
        setIsOpen={setNetworkOpen}
        title="Change Network"
        closeClicked={() => setNetworkOpen(false)}
      >
        <ChainList showAddress setIsSelectNetOpen={setNetworkOpen} />
      </Dropdown>
      <Dropdown
        isOpen={walletOpen}
        setIsOpen={setWalletOpen}
        title="Change Wallet"
        closeClicked={() => setWalletOpen(false)}
      >
        <SetKeyRingPage
          onItemSelect={() => setWalletOpen(false)}
          setSelectedWalletId={setOptionsWalletId}
          setIsSelectWalletOpen={setWalletOpen}
          setIsOptionsOpen={setOptionsOpen}
        />
      </Dropdown>
      <Dropdown
        isOpen={contactsOpen}
        setIsOpen={setContactsOpen}
        title="Your wallets"
        closeClicked={() => setContactsOpen(false)}
      >
        <YourWallets
          onBackButton={() => setContactsOpen(false)}
          selectWalletFromList={(address) => void copyAddress(address)}
        />
      </Dropdown>
      <Dropdown
        isOpen={optionsOpen}
        setIsOpen={setOptionsOpen}
        title="Manage Wallet"
        closeClicked={() => setOptionsOpen(false)}
      >
        <WalletOptions selectedWalletId={optionsWalletId} />
      </Dropdown>
    </HeaderLayout>
  );
});
