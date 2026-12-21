import React, { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import {
  CardanoSendAdapter,
  CardanoMinimumOutputError,
  CardanoSendConfirmation,
  displayAmountToBaseUnits,
} from "@keplr-wallet/stores";
import { InExtensionMessageRequester } from "@keplr-wallet/router-extension";
import {
  GetSignSwitchContextMsg,
  SelectSelectedChainIfCurrentMsg,
  IssueSignSwitchTicketMsg,
  GetSignSwitchTicketValidMsg,
  ClearSignSwitchTicketMsg,
} from "@keplr-wallet/background/build/chains/messages";
import type { SignSwitchContext } from "@keplr-wallet/background/build/chains/messages";
import { BACKGROUND_PORT } from "@keplr-wallet/router";
import { SignTicketUiCache } from "../sign/sign-ticket-ui-cache";
import {
  sameOwner,
  readFreshSignTicket,
  requireTwoFreshSignTickets,
} from "../sign/sign-switch-cta";
import { isNetworkSurfacesSyncMessage } from "../../utils/network-surfaces-sync";
import type { SendAdaDraft } from "@keplr-wallet/background/build/cardano/transaction-types";
import { validateCardanoRecipient } from "@keplr-wallet/hooks";
import { useLocation, useNavigate } from "react-router";
import { formatDisplayAmount } from "../../utils/format";
import { useCardanoBlockfrostLimit } from "../main/use-cardano-blockfrost-limit";
import { CardanoBlockfrostRateLimitBanner } from "../../components-v2/cardano/blockfrost-rate-limit-banner";
import { blockfrostLimitPresentationFromUiError } from "../../utils/cardano-blockfrost";
import type { BlockfrostLimitPresentation } from "@keplr-wallet/background";
import { TransxStatus } from "../../components-v2/transx-status";
import { HeaderLayout } from "@layouts-v2/header-layout";
import { useStore } from "../../stores";
import { formatCardanoQuantity } from "../main/cardano-financial";
import {
  getCardanoPasswordModalInlineError,
  normalizeCardanoDraftError,
  normalizeCardanoSubmitError,
  parseCardanoUiErrorMessage,
} from "./send-phase-2-helpers";
import style from "./style.module.scss";

const ada = { coinDenom: "ADA", coinMinimalDenom: "lovelace", coinDecimals: 6 };

export type CardanoSendIntent = {
  chainId: string;
  vaultId?: string;
  accountIndex?: unknown;
};
export const CardanoSendPage = observer(
  ({ requestedIntent }: { requestedIntent?: CardanoSendIntent }) => {
    const {
      chainStore,
      keyRingStore,
      cardanoQueriesStore: financial,
    } = useStore();
    const navigate = useNavigate();
    const params = new URLSearchParams(useLocation().search);
    const detached = params.get("detached") === "true";
    const readAccount = () => {
      const path = keyRingStore.selectedKeyInfo?.insensitive?.["bip44Path"];
      return path && typeof path === "object" ? path["account"] : undefined;
    };
    const [intent] = useState(
      () =>
        requestedIntent || {
          chainId: chainStore.current.chainId,
          vaultId: keyRingStore.selectedKeyInfo?.id,
          accountIndex: readAccount(),
        }
    );
    const chainId = intent.chainId;
    const requester = useMemo(() => new InExtensionMessageRequester(), []);
    const cache = useMemo(() => new SignTicketUiCache(), []);
    const draftContext = useRef<SignSwitchContext>();
    const switchContext = useRef<{
      original: SignSwitchContext;
      selected: SignSwitchContext;
    }>();
    const readContext = () =>
      requester.sendMessage(BACKGROUND_PORT, new GetSignSwitchContextMsg());
    const clearTicket = (id: string) => {
      cache.invalidate();
      return requester
        .sendMessage(BACKGROUND_PORT, new ClearSignSwitchTicketMsg(id))
        .catch(() => undefined);
    };
    const intentOwnerCurrent = () =>
      keyRingStore.status === "unlocked" &&
      keyRingStore.selectedKeyInfo?.id === intent.vaultId &&
      readAccount() === intent.accountIndex;
    const networkMatches = chainStore.current.chainId === chainId;
    const adapter = useMemo(
      () => new CardanoSendAdapter(new InExtensionMessageRequester(), chainId),
      [chainId]
    );
    const snapshot = networkMatches ? financial.snapshot : undefined;
    const [online, setOnline] = useState(navigator.onLine);
    useEffect(() => {
      const update = () => setOnline(navigator.onLine);
      window.addEventListener("online", update);
      window.addEventListener("offline", update);
      return () => {
        window.removeEventListener("online", update);
        window.removeEventListener("offline", update);
      };
    }, []);
    const draftRef = useRef<SendAdaDraft>();
    // Keeps a completed receipt visible while the foreground projection catches up.
    // It cannot authorize a draft or any further signing operation.
    const receiptRef = useRef<CardanoSendConfirmation>();
    // Includes boot/session/selection/config generations, so A→B→A cannot revive a review.
    const readIdentity = () => {
      const live = financial.snapshot;
      const path = keyRingStore.selectedKeyInfo?.insensitive?.["bip44Path"];
      const selectedAccount =
        path && typeof path === "object" ? path["account"] : undefined;
      return navigator.onLine !== false &&
        keyRingStore.status === "unlocked" &&
        live &&
        intentOwnerCurrent() &&
        (chainStore.current.chainId === chainId ||
          ((draftRef.current || receiptRef.current) &&
            draftContext.current?.selection.chainId === chainId &&
            draftContext.current.selection.revision ===
              live.owner.authorityRevision &&
            (cache.valid === true || !!receiptRef.current))) &&
        live.owner.fullChainId === chainId &&
        live.owner.accountIndex === selectedAccount &&
        keyRingStore.selectedKeyInfo?.id === live.owner.vaultId &&
        financial.history.contextKey
        ? JSON.stringify([financial.history.contextKey, live.owner])
        : undefined;
    };
    const identity = readIdentity();
    const [recipient, setRecipient] = useState(
      params.get("defaultRecipient") || ""
    );
    const [amount, setAmount] = useState(params.get("defaultAmount") || "");
    const [assetId, setAssetId] = useState(
      params.get("defaultDenom")?.startsWith("cardanonative:")
        ? params.get("defaultDenom")!.slice("cardanonative:".length)
        : ""
    );
    const [memo, setMemo] = useState(params.get("defaultMemo") || "");
    const [reviewCurrency, setReviewCurrency] = useState(ada);
    const [draft, setDraft] = useState<SendAdaDraft>();
    const [password, setPassword] = useState("");
    const [passwordOpen, setPasswordOpen] = useState(false);
    const [error, setError] = useState("");
    const [limitError, setLimitError] = useState<BlockfrostLimitPresentation>();
    const providerLimit = useCardanoBlockfrostLimit(
      chainId,
      keyRingStore.status === "unlocked" && networkMatches
    );
    const visibleLimit = providerLimit || limitError;
    useEffect(() => {
      if (!limitError) return;
      const timer = setTimeout(() => setLimitError(undefined), 2000);
      return () => clearTimeout(timer);
    }, [limitError]);
    const isRateLimited = !!(
      visibleLimit?.showBuiltinLimitCta || visibleLimit?.showUserKeyLimitWarning
    );
    const [reviewAttempted, setReviewAttempted] = useState(false);
    const [recipientTouched, setRecipientTouched] = useState(false);
    const [receipt, setReceipt] = useState<CardanoSendConfirmation>();
    const [trackedStatus, setTrackedStatus] = useState<
      "pending" | "confirmed" | "rejected"
    >("pending");
    const [busy, setBusy] = useState(false);
    const flight = useRef(false);
    const generation = useRef(0);
    const mounted = useRef(true);
    useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    }, []);
    useEffect(() => {
      generation.current++;
      cache.invalidate();
      draftContext.current = undefined;
      setDraft(undefined);
      setPassword("");
      setPasswordOpen(false);
      receiptRef.current = undefined;
      setReceipt(undefined);
      setError("");
      setLimitError(undefined);
      return () => {
        generation.current++;
        const old = draftRef.current;
        draftRef.current = undefined;
        if (old) {
          void adapter.discard(old);
          void clearTicket(old.draftId);
        }
      };
    }, [identity, adapter]);
    useEffect(() => {
      if (!draft || !Number.isFinite(draft.expiresAt)) return;
      const timer = setTimeout(() => {
        generation.current++;
        if (draftRef.current === draft) draftRef.current = undefined;
        void adapter.discard(draft);
        void clearTicket(draft.draftId);
        setDraft(undefined);
        setPassword("");
        setPasswordOpen(false);
        setError("Transaction expired. Review a new transaction.");
      }, Math.max(0, draft.expiresAt - Date.now()));
      return () => clearTimeout(timer);
    }, [draft, adapter]);
    const contextKey = financial.history.contextKey;
    useEffect(() => {
      if (!contextKey || !networkMatches || !intentOwnerCurrent()) return;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let polling = false;
      const retry = async () => {
        if (stopped || polling || financial.history.contextKey !== contextKey)
          return;
        if (financial.snapshot) return;
        polling = true;
        try {
          if (
            document.visibilityState !== "hidden" &&
            financial.state !== "loading"
          )
            await financial.refresh();
        } finally {
          polling = false;
          if (!stopped && !financial.snapshot) timer = setTimeout(retry, 2000);
        }
      };
      const resume = () => {
        if (document.visibilityState !== "hidden") {
          if (timer) clearTimeout(timer);
          void retry();
        }
      };
      if (!financial.snapshot) timer = setTimeout(retry, 2000);
      document.addEventListener("visibilitychange", resume);
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        document.removeEventListener("visibilitychange", resume);
      };
    }, [financial, contextKey, networkMatches]);
    useEffect(() => {
      const invalidate = () => {
        cache.invalidate();
        const old = draftRef.current,
          context = draftContext.current;
        const token = generation.current;
        if (old && context)
          void readFreshSignTicket(
            cache,
            context,
            readContext,
            async () =>
              (
                await requester.sendMessage(
                  BACKGROUND_PORT,
                  new GetSignSwitchTicketValidMsg(old.draftId, chainId)
                )
              ).valid,
            () =>
              token === generation.current &&
              draftRef.current === old &&
              intentOwnerCurrent()
          ).then((valid) => {
            if (
              !valid &&
              token === generation.current &&
              draftRef.current === old
            ) {
              generation.current++;
              draftRef.current = undefined;
              draftContext.current = undefined;
              setDraft(undefined);
              setPassword("");
              setPasswordOpen(false);
              void clearTicket(old.draftId);
              void adapter.discard(old);
            }
          });
      };
      const message = (msg: unknown) => {
        if (isNetworkSurfacesSyncMessage(msg)) invalidate();
      };
      window.addEventListener("focus", invalidate);
      document.addEventListener("visibilitychange", invalidate);
      browser.runtime.onMessage.addListener(message);
      return () => {
        window.removeEventListener("focus", invalidate);
        document.removeEventListener("visibilitychange", invalidate);
        browser.runtime.onMessage.removeListener(message);
        cache.invalidate();
      };
    }, [cache]);
    const contextMatchesSnapshot = (context: SignSwitchContext) => {
      const live = financial.snapshot;
      return (
        intentOwnerCurrent() &&
        context.owner.vaultId === intent.vaultId &&
        context.owner.accountIndex === intent.accountIndex &&
        context.selection.chainId === chainId &&
        live?.owner.fullChainId === chainId &&
        live.owner.vaultId === context.owner.vaultId &&
        live.owner.accountIndex === context.owner.accountIndex &&
        live.owner.bootId === context.owner.bootId &&
        live.owner.selectionEpoch === context.owner.identityRevision &&
        live.owner.vaultSessionEpoch === context.owner.vaultSessionEpoch &&
        live.owner.authorityRevision === context.selection.revision
      );
    };
    const switchNetwork = async () => {
      if (flight.current || !intentOwnerCurrent()) return;
      flight.current = true;
      setBusy(true);
      setError("");
      const token = generation.current;
      try {
        const original = await readContext();
        if (
          token !== generation.current ||
          !intentOwnerCurrent() ||
          original.owner.vaultId !== intent.vaultId ||
          original.owner.accountIndex !== intent.accountIndex
        )
          return;
        const result = await requester.sendMessage(
          BACKGROUND_PORT,
          new SelectSelectedChainIfCurrentMsg(
            chainId,
            original.selection,
            original.owner
          )
        );
        // Even a revoked-context response carries a real committed ACK.
        if (result.status !== "not_current")
          await chainStore.syncNetworkProjection();
        if (!mounted.current || !intentOwnerCurrent()) return;
        switch (result.status) {
          case "not_current":
            throw Error("Network changed. Retry the switch.");
          case "selected_context_revoked":
            switchContext.current = undefined;
            throw Error(
              "Wallet changed after network switch. Start a new send."
            );
          case "selected": {
            const fresh = await readContext();
            if (
              !mounted.current ||
              !intentOwnerCurrent() ||
              !sameOwner(original.owner, fresh.owner) ||
              fresh.selection.chainId !== result.selection.chainId ||
              fresh.selection.revision !== result.selection.revision
            )
              return;
            cache.invalidate();
            switchContext.current = {
              original,
              selected: { selection: result.selection, owner: result.owner },
            };
            break;
          }
        }
      } catch (e) {
        if (token === generation.current)
          setError(e instanceof Error ? e.message : "Network switch failed");
      } finally {
        flight.current = false;
        setBusy(false);
      }
    };
    const compensate = async (
      built: SendAdaDraft,
      context: SignSwitchContext
    ) => {
      const switched = switchContext.current;
      if (
        !switched ||
        switched.original.selection.chainId === chainId ||
        switched.selected.selection.revision !== context.selection.revision ||
        !sameOwner(switched.selected.owner, context.owner)
      )
        return;
      const result = await requester.sendMessage(
        BACKGROUND_PORT,
        new SelectSelectedChainIfCurrentMsg(
          switched.original.selection.chainId,
          context.selection,
          context.owner,
          "compensate",
          {
            draftId: built.draftId,
            chainId,
            authorityRevision: context.selection.revision,
          }
        )
      );
      if (result.status !== "not_current")
        await chainStore.syncNetworkProjection();
      switchContext.current = undefined;
    };
    const asset = snapshot?.assets.find((item) => item.assetId === assetId);
    const currency = asset
      ? {
          coinDenom: asset.ticker || asset.name || asset.assetId,
          coinMinimalDenom: "cardanonative:" + asset.assetId,
          coinDecimals: asset.decimals ?? 0,
        }
      : ada;
    const cancel = () => {
      generation.current++;
      const old = draftRef.current;
      draftRef.current = undefined;
      setDraft(undefined);
      setPassword("");
      setPasswordOpen(false);
      setError("");
      if (old) {
        void adapter.discard(old);
        void clearTicket(old.draftId);
      }
    };
    const invalidateForm = () => {
      generation.current++;
      const old = draftRef.current;
      draftRef.current = undefined;
      if (old) {
        void adapter.discard(old);
        void clearTicket(old.draftId);
      }
      setError("");
    };
    const prepare = async (max = false) => {
      if (flight.current || !identity || !snapshot || isRateLimited) return;
      flight.current = true;
      setBusy(true);
      setError("");
      setReviewAttempted(true);
      const captured = identity,
        token = ++generation.current;
      const assertCurrent = () => {
        if (token !== generation.current || readIdentity() !== captured)
          throw Error("Wallet changed. Review a new transaction.");
      };
      let built: SendAdaDraft | undefined;
      let context: SignSwitchContext | undefined;
      let ticketIssued = false;
      try {
        context = await readContext();
        assertCurrent();
        if (!contextMatchesSnapshot(context))
          throw Error("Wait for fresh wallet balances before reviewing.");
        if (!recipient.trim()) throw Error("Recipient address is required");
        validateCardanoRecipient(recipient, chainId);
        let value = amount;
        if (max)
          value = formatCardanoQuantity(
            asset?.quantity || snapshot.available,
            currency.coinDecimals
          );
        const units = displayAmountToBaseUnits(value, currency.coinDecimals);
        if (BigInt(units) > BigInt(asset?.quantity || snapshot.available))
          throw Error("Amount exceeds available balance");
        // Estimate only through real drafts. SDK coin selection may require an ADA change output.
        if (max && !asset) {
          const buildCandidate = async (candidate: bigint) => {
            const draft = await adapter.prepare(
              formatCardanoQuantity(candidate.toString(), 6),
              ada,
              recipient,
              memo || undefined
            );
            if (token !== generation.current || readIdentity() !== captured) {
              await adapter.discard(draft);
              assertCurrent();
            }
            return draft;
          };
          let minimum = BigInt(1);
          let probe: SendAdaDraft;
          try {
            probe = await buildCandidate(minimum);
          } catch (e) {
            assertCurrent();
            if (!(e instanceof CardanoMinimumOutputError)) throw e;
            minimum = BigInt(e.minimumOutputLovelace);
            probe = await buildCandidate(minimum);
          }
          const maximum =
            BigInt(snapshot.available) - BigInt(probe.summary.fee);
          await adapter.discard(probe);
          assertCurrent();
          if (maximum < minimum)
            throw Error("Insufficient ADA for amount and fee");
          let candidate = maximum;
          let needsChangeSearch = false;
          for (let attempt = 0; attempt < 5; attempt++) {
            try {
              built = await buildCandidate(candidate);
            } catch (e) {
              assertCurrent();
              if (
                !/\butxo (fully depleted|balance insufficient)\b/i.test(
                  e instanceof Error ? e.message : ""
                )
              )
                throw e;
              needsChangeSearch = true;
              break;
            }
            const next = BigInt(snapshot.available) - BigInt(built.summary.fee);
            if (next === candidate) break;
            await adapter.discard(built);
            built = undefined;
            assertCurrent();
            candidate = next;
          }
          if (needsChangeSearch || !built) {
            let low = minimum,
              high = candidate - BigInt(1);
            for (let attempt = 0; low < high && attempt < 64; attempt++) {
              const mid = (low + high + BigInt(1)) / BigInt(2);
              let result: SendAdaDraft | undefined;
              try {
                result = await buildCandidate(mid);
              } catch (e) {
                assertCurrent();
                if (
                  !/\butxo (fully depleted|balance insufficient)\b/i.test(
                    e instanceof Error ? e.message : ""
                  )
                )
                  throw e;
              }
              if (result) {
                if (built) await adapter.discard(built);
                built = result;
                low = mid;
                assertCurrent();
              } else high = mid - BigInt(1);
            }
            if (low < high)
              throw Error(
                "Unable to calculate maximum amount. Enter a smaller amount."
              );
            if (!built || BigInt(built.summary.amount) !== low) {
              if (built) await adapter.discard(built);
              built = await buildCandidate(low);
            }
          }
          value = formatCardanoQuantity(built.summary.amount, 6);
        } else {
          built = await adapter.prepare(
            value,
            currency,
            recipient,
            memo || undefined
          );
        }
        if (token !== generation.current || readIdentity() !== captured) {
          await adapter.discard(built);
          return;
        }
        if (
          built.owner.vaultId !== snapshot.owner.vaultId ||
          built.owner.accountIndex !== snapshot.owner.accountIndex ||
          built.owner.fullChainId !== chainId ||
          built.summary.selectedAccountAddress !== snapshot.address
        )
          throw Error("Wallet changed. Review a new transaction.");
        if (BigInt(built.summary.total) > BigInt(snapshot.available))
          throw Error("Insufficient ADA for amount and fee");
        assertCurrent();
        const fresh = await readContext();
        assertCurrent();
        if (
          !sameOwner(context.owner, fresh.owner) ||
          fresh.selection.revision !== context.selection.revision ||
          !contextMatchesSnapshot(fresh)
        )
          throw Error("Wallet changed. Review a new transaction.");
        await requester.sendMessage(
          BACKGROUND_PORT,
          new IssueSignSwitchTicketMsg(built.draftId, chainId)
        );
        ticketIssued = true;
        cache.invalidate();
        assertCurrent();
        draftContext.current = fresh;
        const ticketCurrent = () =>
          token === generation.current && readIdentity() === captured;
        if (
          !(await readFreshSignTicket(
            cache,
            fresh,
            readContext,
            async () =>
              (
                await requester.sendMessage(
                  BACKGROUND_PORT,
                  new GetSignSwitchTicketValidMsg(built!.draftId, chainId)
                )
              ).valid,
            ticketCurrent
          ))
        )
          throw Error("Network context changed. Review a new transaction.");
        assertCurrent();
        setAmount(value);
        setReviewCurrency({ ...currency });
        draftRef.current = built;
        setDraft(built);
      } catch (e) {
        if (built) {
          if (
            ticketIssued &&
            context &&
            token === generation.current &&
            readIdentity() === captured
          ) {
            try {
              await compensate(built, context);
            } catch {
              /* A newer owner/ticket/selection wins. */
            }
          }
          await clearTicket(built.draftId);
          await adapter.discard(built);
        }
        if (token === generation.current && readIdentity() === captured) {
          setLimitError(
            blockfrostLimitPresentationFromUiError(
              e instanceof Error ? e.message : ""
            )
          );
          setError(
            normalizeCardanoDraftError({
              rawError:
                e instanceof Error ? e.message : "Unable to build transaction",
              cardanoDenom: "ADA",
              sendCurrencyDenom: currency.coinDenom,
              sendCurrencyCoinDecimals: currency.coinDecimals,
              nativeAdaCoinDecimals: 6,
            }) || "Provider rate limit reached. Please wait and retry."
          );
        }
      } finally {
        flight.current = false;
        setBusy(false);
      }
    };
    const confirm = async () => {
      if (flight.current || !draft || !identity || isRateLimited) return;
      flight.current = true;
      setBusy(true);
      setError("");
      const captured = identity,
        token = generation.current;
      try {
        const context = draftContext.current;
        if (!context) throw Error("Review a new transaction.");
        const current = () =>
          token === generation.current &&
          readIdentity() === captured &&
          draftRef.current === draft;
        await requireTwoFreshSignTickets(
          () =>
            readFreshSignTicket(
              cache,
              context,
              readContext,
              async () =>
                (
                  await requester.sendMessage(
                    BACKGROUND_PORT,
                    new GetSignSwitchTicketValidMsg(draft.draftId, chainId)
                  )
                ).valid,
              current
            ),
          current
        );
        const valid = await keyRingStore.checkPassword(password);
        if (token !== generation.current || readIdentity() !== captured) return;
        if (!valid) {
          setError("Invalid password");
          return;
        }
        await requireTwoFreshSignTickets(
          () =>
            readFreshSignTicket(
              cache,
              context,
              readContext,
              async () =>
                (
                  await requester.sendMessage(
                    BACKGROUND_PORT,
                    new GetSignSwitchTicketValidMsg(draft.draftId, chainId)
                  )
                ).valid,
              current
            ),
          current
        );
        const result = await adapter.confirm(draft, password);
        if (token !== generation.current || readIdentity() !== captured) return;
        receiptRef.current = result;
        await clearTicket(draft.draftId);
        if (token !== generation.current || readIdentity() !== captured) return;
        draftRef.current = undefined;
        setPassword("");
        setPasswordOpen(false);
        setDraft(undefined);
        setReceipt(result);
        if (detached) window.close();
      } catch (e) {
        await clearTicket(draft.draftId);
        await adapter.discard(draft);
        if (token === generation.current && readIdentity() === captured) {
          setPassword("");
          draftRef.current = undefined;
          setDraft(undefined);
          setPasswordOpen(false);
          const message =
            e instanceof Error
              ? e.message
              : "Transaction outcome unavailable. Check activity before sending again.";
          setLimitError(blockfrostLimitPresentationFromUiError(message));
          const parsed = parseCardanoUiErrorMessage(message);
          setError(
            getCardanoPasswordModalInlineError({
              parsedCode: parsed.code,
              message,
            }) ||
              normalizeCardanoSubmitError(message) ||
              "Provider rate limit reached. Please wait and check activity before retrying."
          );
        }
      } finally {
        flight.current = false;
        setBusy(false);
      }
    };

    let recipientIsValid = false;
    try {
      validateCardanoRecipient(recipient, chainId);
      recipientIsValid = true;
    } catch {
      /* Do not show self-send warning for invalid addresses. */
    }
    return (
      <HeaderLayout
        showChainName={true}
        canChangeChainInfo={true}
        alternativeTitle="Send"
        onBackButton={() => navigate(-1)}
      >
        <section
          aria-label="Cardano send"
          style={{ padding: 16, overflowWrap: "anywhere" }}
        >
          {!networkMatches && intentOwnerCurrent() && (
            <div>
              <p>
                Requested network: {chainId}. Switch network and review a new
                transaction.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void switchNetwork()}
              >
                Switch network and review
              </button>
            </div>
          )}
          {!intentOwnerCurrent() && (
            <p role="alert">Sender changed. Start a new send.</p>
          )}
          {!identity && (
            <p role="status">
              {!online
                ? "You are offline. Reconnect before sending."
                : financial.state === "error"
                ? "Wallet unavailable. Retrying…"
                : "Wallet is syncing. Wait for an available balance."}
            </p>
          )}
          {financial.state === "error" && !receipt && (
            <p role="alert">
              {financial.error || "Balance unavailable. Retrying…"}
            </p>
          )}
          {!receipt && isRateLimited && (
            <CardanoBlockfrostRateLimitBanner presentation={visibleLimit} />
          )}
          {error && !receipt && !isRateLimited && <p role="alert">{error}</p>}
          {!error &&
            !receipt &&
            !draft &&
            (recipientTouched || reviewAttempted) &&
            !recipient.trim() && (
              <p role="alert">Recipient address is required</p>
            )}
          {!receipt &&
            recipientIsValid &&
            recipient.trim() === snapshot?.address &&
            recipient.trim() && (
              <p role="note">You are sending to your own wallet.</p>
            )}
          {receipt && identity ? (
            <TransxStatus
              status={
                trackedStatus === "confirmed"
                  ? "success"
                  : trackedStatus === "rejected"
                  ? "failed"
                  : "pending"
              }
              cardanoSendTxTracking={{
                txId: receipt.txId,
                chainId: receipt.owner.fullChainId,
                active: true,
                ownerKey: identity,
                getOwnerKey: readIdentity,
                onStatus: setTrackedStatus,
              }}
            >
              <div
                role="dialog"
                aria-label="Transaction status"
                className={style["cardanoStatusContent"]}
              >
                <h2>
                  {trackedStatus === "confirmed"
                    ? "Transaction confirmed"
                    : trackedStatus === "rejected"
                    ? "Transaction failed"
                    : "Transaction pending"}
                </h2>
                <p>
                  {trackedStatus === "confirmed"
                    ? "Confirmed on chain."
                    : trackedStatus === "rejected"
                    ? "Transaction rejected. Check activity for details."
                    : receipt.status === "unknown"
                    ? "Submission outcome unknown. Tracking this transaction; do not resend."
                    : "Submitted. Waiting for confirmation."}
                </p>
                <p aria-label="Transaction id">{receipt.txId}</p>
                {financial.history.error && (
                  <p role="alert">{financial.history.error}</p>
                )}
                <button
                  type="button"
                  onClick={() => void financial.history.refresh()}
                >
                  Refresh status
                </button>
                <button type="button" onClick={() => navigate("/activity")}>
                  View activity
                </button>
              </div>
            </TransxStatus>
          ) : draft && identity ? (
            <div aria-label="Transaction review">
              <h2>Review transaction</h2>
              <dl>
                <dt>Network</dt>
                <dd>{chainStore.current.chainName}</dd>
                <dt>From</dt>
                <dd>{draft.summary.selectedAccountAddress}</dd>
                <dt>To</dt>
                <dd>{draft.summary.to}</dd>
                <dt>ADA</dt>
                <dd>
                  {formatDisplayAmount(
                    formatCardanoQuantity(draft.summary.amount, 6),
                    { coinDecimals: 6 }
                  )}
                </dd>
                {draft.summary.assets?.map((item) => (
                  <React.Fragment key={item.assetId}>
                    <dt>{item.assetId}</dt>
                    <dd>
                      {formatDisplayAmount(
                        formatCardanoQuantity(
                          item.amount,
                          reviewCurrency.coinDecimals
                        ),
                        { coinDecimals: reviewCurrency.coinDecimals }
                      )}{" "}
                      {reviewCurrency.coinDenom} ({item.amount} base units)
                    </dd>
                  </React.Fragment>
                ))}
                <dt>Fee (ADA)</dt>
                <dd>{formatCardanoQuantity(draft.summary.fee, 6)}</dd>
                <dt>Minimum ADA for assets</dt>
                <dd>
                  {formatCardanoQuantity(draft.summary.minAdaForTokens, 6)}
                </dd>
                <dt>Total ADA</dt>
                <dd>{formatCardanoQuantity(draft.summary.total, 6)}</dd>
                <dt>Memo</dt>
                <dd>{draft.summary.memo || "None"}</dd>
              </dl>
              {passwordOpen ? (
                <form
                  role="dialog"
                  aria-label="Confirm spending password"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void confirm();
                  }}
                >
                  <label>
                    Password
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  <button
                    disabled={busy || !password || isRateLimited}
                    type="submit"
                  >
                    Confirm send
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPasswordOpen(true)}
                >
                  Continue
                </button>
              )}
              <button type="button" onClick={cancel}>
                Cancel
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void prepare();
              }}
            >
              <label>
                Asset
                <select
                  value={assetId}
                  onChange={(e) => {
                    invalidateForm();
                    setAssetId(e.target.value);
                    setAmount("");
                  }}
                >
                  <option value="">ADA</option>
                  {snapshot?.assets
                    .filter((item) => !item.isNft)
                    .map((item) => (
                      <option key={item.assetId} value={item.assetId}>
                        {item.ticker || item.name || item.assetId}
                        {item.decimals === undefined ? " (raw units)" : ""}
                      </option>
                    ))}
                </select>
              </label>
              <p>
                Available:{" "}
                {formatCardanoQuantity(
                  asset?.quantity || snapshot?.available || "0",
                  currency.coinDecimals
                )}{" "}
                {currency.coinDenom}
              </p>
              <label>
                Recipient
                <input
                  value={recipient}
                  onChange={(e) => {
                    invalidateForm();
                    setRecipient(e.target.value);
                  }}
                  onBlur={() => setRecipientTouched(true)}
                />
              </label>
              <label>
                Amount
                <input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => {
                    invalidateForm();
                    setAmount(e.target.value);
                  }}
                />
              </label>
              <label>
                Memo
                <input
                  value={memo}
                  onChange={(e) => {
                    invalidateForm();
                    setMemo(e.target.value);
                  }}
                />
              </label>
              <button
                type="button"
                disabled={busy || !identity || !recipient || isRateLimited}
                onClick={() => void prepare(true)}
              >
                Max
              </button>
              {busy && (
                <button type="button" onClick={cancel}>
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={
                  busy ||
                  isRateLimited ||
                  !identity ||
                  !amount ||
                  ((recipientTouched || reviewAttempted) && !recipient.trim())
                }
              >
                Review transaction
              </button>
            </form>
          )}
        </section>
      </HeaderLayout>
    );
  }
);
