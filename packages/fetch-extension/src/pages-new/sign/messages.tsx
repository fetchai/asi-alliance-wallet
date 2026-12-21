/* eslint-disable react/display-name */

import React, { FunctionComponent, useEffect, useMemo, useState } from "react";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { CoinUtils, Coin } from "@keplr-wallet/unit";
import { IntlShape, FormattedMessage, useIntl } from "react-intl";
import { Currency } from "@keplr-wallet/types";
import { Button, Badge, Label } from "reactstrap";
import { observer } from "mobx-react-lite";
import { useStore } from "../../stores";
import yaml from "js-yaml";

import { Buffer } from "buffer/";
import { CoinPrimitive } from "@keplr-wallet/stores";
import { clearDecimals } from "./decimals";
import { Any } from "@keplr-wallet/proto-types/google/protobuf/any";
import { Grant } from "@keplr-wallet/proto-types/cosmos/authz/v1beta1/authz";
import {
  AuthorizationType,
  StakeAuthorization,
} from "@keplr-wallet/proto-types/cosmos/staking/v1beta1/authz";
import { SendAuthorization } from "@keplr-wallet/proto-types/cosmos/bank/v1beta1/authz";
import { UnsignedTransaction } from "@ethersproject/transactions";

export interface MessageObj {
  readonly type: string;
  readonly value: unknown;
}

export interface MsgSend {
  value: {
    amount: [
      {
        amount: string;
        denom: string;
      }
    ];
    from_address: string;
    to_address: string;
  };
}

export interface MsgTransfer {
  value: {
    source_port: string;
    source_channel: string;
    token: {
      denom: string;
      amount: string;
    };
    sender: string;
    receiver: string;
    timeout_height: {
      revision_number: string | undefined;
      revision_height: string;
    };
  };
}

export interface MsgDelegate {
  value: {
    amount: {
      amount: string;
      denom: string;
    };
    delegator_address: string;
    validator_address: string;
  };
}

export interface MsgUndelegate {
  value: {
    amount: {
      amount: string;
      denom: string;
    };
    delegator_address: string;
    validator_address: string;
  };
}

export interface MsgWithdrawDelegatorReward {
  value: {
    delegator_address: string;
    validator_address: string;
  };
}

export interface MsgBeginRedelegate {
  value: {
    amount: {
      amount: string;
      denom: string;
    };
    delegator_address: string;
    validator_dst_address: string;
    validator_src_address: string;
  };
}

export interface MsgVote {
  value: {
    proposal_id: string;
    voter: string;
    // In the stargate, option would be the enum (0: empty, 1: yes, 2: abstain, 3: no, 4: no with veto).
    option: string | number;
  };
}

export interface MsgSubmitProposal {
  value: {
    content: any;
    initial_deposit: CoinPrimitive[];
    proposer: string;
  };
}

export interface MsgInstantiateContract {
  value: {
    // Admin field can be omitted.
    admin?: string;
    sender: string;
    code_id: string;
    label: string;
    // eslint-disable-next-line @typescript-eslint/ban-types
    init_msg: object;
    init_funds: [
      {
        amount: string;
        denom: string;
      }
    ];
  };
}

// This message can be a normal cosmwasm message or a secret-wasm message.
export interface MsgExecuteContract {
  value: {
    contract: string;
    // If message is for secret-wasm, msg will be the base64 encoded and encrypted string.
    // eslint-disable-next-line @typescript-eslint/ban-types
    msg: object | string;
    sender: string;
    // The field is for wasm message.
    funds?: [
      {
        amount: string;
        denom: string;
      }
    ];
    // The bottom fields are for secret-wasm message.
    sent_funds?: [
      {
        amount: string;
        denom: string;
      }
    ];
    callback_code_hash?: string;
    callback_sig?: string | null;
  };
}

export interface MsgLink {
  value: {
    links: [
      {
        from: string;
        to: string;
      }
    ];
    neuron: string;
  };
}

// eslint-disable-next-line @typescript-eslint/ban-types
export function renderUnknownMessage(msg: object) {
  return {
    icon: undefined,
    title: "Custom",
    content: (
      <React.Fragment>
        <UnknownMsgView msg={msg} />
      </React.Fragment>
    ),
  };
}

export function renderMsgSend(
  currencies: Currency[],
  intl: IntlShape,
  amount: CoinPrimitive[],
  toAddress: string,
  isEvm?: boolean
) {
  const receives: CoinPrimitive[] = [];
  for (const coinPrimitive of amount) {
    const coin = new Coin(coinPrimitive.denom, coinPrimitive.amount);
    const parsed = CoinUtils.parseDecAndDenomFromCoin(currencies, coin);

    receives.push({
      amount: clearDecimals(parsed.amount),
      denom: parsed.denom,
    });
  }

  return {
    icon: "fas fa-paper-plane",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgSend.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgSend.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          recipient: Bech32Address.shortenAddress(toAddress, 20, isEvm),
          amount: receives
            .map((coin) => {
              return `${coin.amount} ${coin.denom}`;
            })
            .join(","),
        }}
      />
    ),
  };
}

export function renderMsgTransfer(
  currencies: Currency[],
  intl: IntlShape,
  amount: CoinPrimitive,
  receiver: string,
  channelId: string
) {
  const coin = new Coin(amount.denom, amount.amount);
  const parsed = CoinUtils.parseDecAndDenomFromCoin(currencies, coin);

  amount = {
    amount: clearDecimals(parsed.amount),
    denom: parsed.denom,
  };

  return {
    icon: "fas fa-link",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgTransfer.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgTransfer.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          receiver: Bech32Address.shortenAddress(receiver, 20),
          amount: `${amount.amount} ${amount.denom}`,
          channel: channelId,
        }}
      />
    ),
  };
}

export function renderMsgBeginRedelegate(
  currencies: Currency[],
  intl: IntlShape,
  amount: CoinPrimitive,
  validatorSrcAddress: string,
  validatorDstAddress: string
) {
  const parsed = CoinUtils.parseDecAndDenomFromCoin(
    currencies,
    new Coin(amount.denom, amount.amount)
  );

  return {
    icon: "fas fa-layer-group",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgBeginRedelegate.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgBeginRedelegate.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          fromValidator: Bech32Address.shortenAddress(validatorSrcAddress, 24),
          toValidator: Bech32Address.shortenAddress(validatorDstAddress, 24),
          amount: `${clearDecimals(parsed.amount)} ${parsed.denom}`,
        }}
      />
    ),
  };
}

export function renderMsgUndelegate(
  currencies: Currency[],
  intl: IntlShape,
  amount: CoinPrimitive,
  validatorAddress: string
) {
  const parsed = CoinUtils.parseDecAndDenomFromCoin(
    currencies,
    new Coin(amount.denom, amount.amount)
  );

  return {
    icon: "fas fa-layer-group",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgUndelegate.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgUndelegate.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          br: <br />,
          validator: Bech32Address.shortenAddress(validatorAddress, 24),
          amount: `${clearDecimals(parsed.amount)} ${parsed.denom}`,
        }}
      />
    ),
  };
}

export function renderMsgDelegate(
  currencies: Currency[],
  intl: IntlShape,
  amount: CoinPrimitive,
  validatorAddress: string
) {
  const parsed = CoinUtils.parseDecAndDenomFromCoin(
    currencies,
    new Coin(amount.denom, amount.amount)
  );

  return {
    icon: "fas fa-layer-group",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgDelegate.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgDelegate.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          validator: Bech32Address.shortenAddress(validatorAddress, 24),
          amount: `${clearDecimals(parsed.amount)} ${parsed.denom}`,
        }}
      />
    ),
  };
}

export function renderMsgWithdrawDelegatorReward(
  intl: IntlShape,
  validatorAddress: string
) {
  return {
    icon: "fas fa-money-bill",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgWithdrawDelegatorReward.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgWithdrawDelegatorReward.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          validator: Bech32Address.shortenAddress(validatorAddress, 34),
        }}
      />
    ),
  };
}

export function renderMsgVote(
  intl: IntlShape,
  proposalId: string,
  option: string | number
) {
  const textualOption = (() => {
    if (typeof option === "string") {
      return option;
    }

    switch (option) {
      case 0:
        return "Empty";
      case 1:
        return "Yes";
      case 2:
        return "Abstain";
      case 3:
        return "No";
      case 4:
        return "No with veto";
      default:
        return "Unspecified";
    }
  })();

  return {
    icon: "fas fa-vote-yea",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgVote.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgVote.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          id: proposalId,
          option: textualOption,
        }}
      />
    ),
  };
}

export type RequestedMessageContext = {
  readonly chainId: string;
  readonly validate: () => void;
};

export function renderMsgInstantiateContract(
  currencies: Currency[],
  intl: IntlShape,
  initFunds: CoinPrimitive[],
  admin: string | undefined,
  codeId: string,
  label: string,
  // eslint-disable-next-line @typescript-eslint/ban-types
  initMsg: object,
  requestedContext?: RequestedMessageContext
) {
  const funds: { amount: string; denom: string }[] = [];
  for (const coinPrimitive of initFunds) {
    const coin = new Coin(coinPrimitive.denom, coinPrimitive.amount);
    const parsed = CoinUtils.parseDecAndDenomFromCoin(currencies, coin);

    funds.push({
      amount: clearDecimals(parsed.amount),
      denom: parsed.denom,
    });
  }

  return {
    icon: "fas fa-cog",
    title: intl.formatMessage({
      id: "sign.list.message.wasm/MsgInstantiateContract.title",
    }),
    content: (
      <React.Fragment>
        <FormattedMessage
          id="sign.list.message.wasm/MsgInstantiateContract.content"
          values={{
            b: (...chunks: any[]) => <b>{chunks}</b>,
            br: <br />,
            admin: admin ? Bech32Address.shortenAddress(admin, 30) : "",
            ["only-admin-exist"]: (...chunks: any[]) => (admin ? chunks : ""),
            codeId: codeId,
            label: label,
            ["only-funds-exist"]: (...chunks: any[]) =>
              funds.length > 0 ? chunks : "",
            funds: funds
              .map((coin) => {
                return `${coin.amount} ${coin.denom}`;
              })
              .join(","),
          }}
        />
        <br />
        <WasmExecutionMsgView
          msg={initMsg}
          requestedContext={requestedContext}
        />
      </React.Fragment>
    ),
  };
}

export function renderMsgSubmitProposal(
  intl: IntlShape,
  proposer: string,
  content: any,
  initialDeposit: CoinPrimitive[] | undefined
) {
  const proposalTitle = content?.value?.title || content?.title;
  const proposalType = (
    content?.type?.split("/").pop() || content?.["@type"]?.split(".").pop()
  )
    ?.replace(/([A-Z])/g, " $1")
    .trim();

  return {
    icon: "fas fa-file-alt",
    title:
      proposalTitle ||
      intl.formatMessage({
        id: "sign.list.message.cosmos-sdk/MsgSubmitProposal.title",
      }),
    content: (
      <React.Fragment>
        <FormattedMessage
          id="sign.list.message.cosmos-sdk/MsgSubmitProposal.content"
          values={{
            b: (...chunks: any[]) => <b>{chunks}</b>,
            br: <br />,
            proposer: Bech32Address.shortenAddress(proposer, 24),
            proposalType: proposalType || "Proposal",
          }}
        />
        <br />
        <Label
          for="sign-value"
          className="form-control-label"
          style={{
            marginTop: "8px",
            marginBottom: "0",
            display: "block",
            fontSize: "14px",
            color: "inherit",
          }}
        >
          Content:
        </Label>
        <pre
          style={{
            width: "100%",
            whiteSpace: "pre-wrap",
            wordWrap: "break-word",
          }}
        >
          {JSON.stringify(content, null, 2)}
        </pre>
        {initialDeposit && initialDeposit.length > 0 && (
          <React.Fragment>
            <Label
              for="sign-value"
              className="form-control-label"
              style={{
                marginTop: "8px",
                marginBottom: "0",
                display: "block",
                fontSize: "14px",
                color: "inherit",
              }}
            >
              Deposit:
            </Label>
            <pre
              style={{
                width: "100%",
                whiteSpace: "pre-wrap",
                wordWrap: "break-word",
              }}
            >
              {initialDeposit.map((d) => `${d.amount} ${d.denom}`).join(", ")}
            </pre>
          </React.Fragment>
        )}
      </React.Fragment>
    ),
  };
}

export function renderMsgEvmExecuteContract(
  intl: IntlShape,
  sent: CoinPrimitive | undefined,
  // eslint-disable-next-line @typescript-eslint/ban-types
  txnParams: UnsignedTransaction
) {
  return {
    icon: "fas fa-cog",
    title: intl.formatMessage({
      id: "sign.list.message.wasm/MsgExecuteContract.title",
    }),
    content: (
      <React.Fragment>
        <FormattedMessage
          id="sign.list.message.wasm/MsgExecuteContract.content"
          values={{
            b: (...chunks: any[]) => <b>{chunks}</b>,
            br: <br />,
            address: Bech32Address.shortenAddress(txnParams.to ?? "", 26, true),
            ["only-sent-exist"]: (...chunks: any[]) => (sent ? chunks : ""),
            sent: sent ? `${sent.amount} ${sent.denom}` : "",
          }}
        />
        <Label
          for="sign-value"
          className="form-control-label"
          style={{ marginTop: "8px", marginBottom: "0" }}
        >
          Transaction Data:
        </Label>
        <pre
          style={{
            width: "280px",
            whiteSpace: "pre-wrap",
            wordWrap: "break-word",
          }}
        >
          {txnParams.data?.toString()}
        </pre>
      </React.Fragment>
    ),
  };
}

export function renderMsgExecuteContract(
  currencies: Currency[],
  intl: IntlShape,
  sentFunds: CoinPrimitive[],
  callbackCodeHash: string | undefined,
  contract: string,
  // eslint-disable-next-line @typescript-eslint/ban-types
  msg: object | string,
  requestedContext?: RequestedMessageContext
) {
  const sent: { amount: string; denom: string }[] = [];
  for (const coinPrimitive of sentFunds) {
    const coin = new Coin(coinPrimitive.denom, coinPrimitive.amount);
    const parsed = CoinUtils.parseDecAndDenomFromCoin(currencies, coin);

    sent.push({
      amount: clearDecimals(parsed.amount),
      denom: parsed.denom,
    });
  }

  const isSecretWasm = callbackCodeHash != null;

  return {
    icon: "fas fa-cog",
    title: intl.formatMessage({
      id: "sign.list.message.wasm/MsgExecuteContract.title",
    }),
    content: (
      <React.Fragment>
        <FormattedMessage
          id="sign.list.message.wasm/MsgExecuteContract.content"
          values={{
            b: (...chunks: any[]) => <b>{chunks}</b>,
            br: <br />,
            address: Bech32Address.shortenAddress(contract, 26),
            ["only-sent-exist"]: (...chunks: any[]) =>
              sent.length > 0 ? chunks : "",
            sent: sent
              .map((coin) => {
                return `${coin.amount} ${coin.denom}`;
              })
              .join(","),
          }}
        />
        {isSecretWasm ? (
          <React.Fragment>
            <br />
            <Badge
              color="primary"
              pill
              style={{ marginTop: "6px", marginBottom: "6px" }}
            >
              <FormattedMessage id="sign.list.message.wasm/MsgExecuteContract.content.badge.secret-wasm" />
            </Badge>
          </React.Fragment>
        ) : (
          <br />
        )}
        <WasmExecutionMsgView msg={msg} requestedContext={requestedContext} />
      </React.Fragment>
    ),
  };
}

export function renderGenericMsgGrant(
  intl: IntlShape,
  granteeAddress: string,
  expiration: Grant["expiration"],
  grantTypeUrl: Any["typeUrl"]
) {
  return {
    icon: "fas fa-key",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgGrant.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgGrant.generic.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          grantee: Bech32Address.shortenAddress(granteeAddress, 24),
          grantType: grantTypeUrl
            ? grantTypeUrl.split(".").slice(-1)[0]
            : intl.formatMessage({
                id: "sign.list.message.cosmos-sdk/MsgGrant.unspecified",
              }),
          expirationDate: intl.formatDate(expiration),
        }}
      />
    ),
  };
}

const stakingGrantTypes: Record<AuthorizationType, string> = {
  [AuthorizationType.AUTHORIZATION_TYPE_DELEGATE]:
    "sign.list.message.cosmos-sdk/MsgDelegate.title",
  [AuthorizationType.AUTHORIZATION_TYPE_REDELEGATE]:
    "sign.list.message.cosmos-sdk/MsgBeginRedelegate.title",
  [AuthorizationType.AUTHORIZATION_TYPE_UNDELEGATE]:
    "sign.list.message.cosmos-sdk/MsgUndelegate.title",
  [AuthorizationType.AUTHORIZATION_TYPE_UNSPECIFIED]:
    "sign.list.message.cosmos-sdk/MsgGrant.unspecified",
  [AuthorizationType.UNRECOGNIZED]:
    "sign.list.message.cosmos-sdk/MsgGrant.unrecognized",
};

export function renderStakeMsgGrant(
  currencies: Currency[],
  intl: IntlShape,
  grantee: string,
  expiration: Grant["expiration"],
  stakingSettings: StakeAuthorization
) {
  const parsedMaxAmount =
    stakingSettings.maxTokens &&
    CoinUtils.parseDecAndDenomFromCoin(
      currencies,
      new Coin(
        stakingSettings.maxTokens.denom,
        stakingSettings.maxTokens.amount
      )
    );

  return {
    icon: "fas fa-key",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgGrant.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgGrant.staking.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          br: <br />,
          grantee: Bech32Address.shortenAddress(grantee, 24),
          grantType: intl.formatMessage({
            id: stakingGrantTypes[stakingSettings.authorizationType],
          }),
          expirationDate: intl.formatDate(expiration),
          validatorListType: intl.formatMessage({
            id: stakingSettings.allowList?.address.length
              ? "sign.list.message.cosmos-sdk/MsgGrant.staking.validatorAllowedLabel"
              : "sign.list.message.cosmos-sdk/MsgGrant.staking.validatorDeniedLabel",
          }),
          validators: intl.formatList(
            (
              stakingSettings.allowList?.address ||
              stakingSettings.denyList?.address ||
              []
            ).map((valAddress) => Bech32Address.shortenAddress(valAddress, 24))
          ),
          maxAmount: parsedMaxAmount
            ? `${clearDecimals(parsedMaxAmount.amount)} ${
                parsedMaxAmount.denom
              }`
            : intl.formatMessage({
                id: "sign.list.message.cosmos-sdk/MsgGrant.unlimited",
              }),
        }}
      />
    ),
  };
}

export function renderSendMsgGrant(
  currencies: Currency[],
  intl: IntlShape,
  granteeAddress: string,
  expiration: Grant["expiration"],
  sendSettings: SendAuthorization
) {
  const maxAmount =
    intl.formatList(
      sendSettings.spendLimit
        ?.map((amount) =>
          CoinUtils.parseDecAndDenomFromCoin(
            currencies,
            new Coin(amount.denom, amount.amount)
          )
        )
        ?.map((coin) => `${clearDecimals(coin.amount)} ${coin.denom}`)
    ) ||
    intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgGrant.unlimited",
    });

  return {
    icon: "fas fa-key",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgGrant.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgGrant.sending.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          br: <br />,
          grantee: Bech32Address.shortenAddress(granteeAddress, 24),
          maxAmount,
          expirationDate: intl.formatDate(expiration),
        }}
      />
    ),
  };
}

export function renderMsgRevoke(
  intl: IntlShape,
  revokeType: string,
  granteeAddress: string
) {
  return {
    icon: "fas fa-lock",
    title: intl.formatMessage({
      id: "sign.list.message.cosmos-sdk/MsgRevoke.title",
    }),
    content: (
      <FormattedMessage
        id="sign.list.message.cosmos-sdk/MsgRevoke.content"
        values={{
          b: (...chunks: any[]) => <b>{chunks}</b>,
          revokeType: revokeType.split(".").slice(-1)[0],
          grantee: Bech32Address.shortenAddress(granteeAddress, 24),
        }}
      />
    ),
  };
}

export const WasmExecutionMsgView: FunctionComponent<{
  // eslint-disable-next-line @typescript-eslint/ban-types
  msg: object | string;
  requestedContext?: RequestedMessageContext;
}> = observer(({ msg, requestedContext }) => {
  const { accountStore } = useStore();

  const [isOpen, setIsOpen] = useState(true);
  const intl = useIntl();

  const toggleOpen = () => setIsOpen((isOpen) => !isOpen);

  const [detailsMsg, setDetailsMsg] = useState(() =>
    JSON.stringify(msg, null, 2)
  );
  const [warningMsg, setWarningMsg] = useState("");

  useEffect(() => {
    let cancelled = false;
    setDetailsMsg(JSON.stringify(msg, null, 2));
    setWarningMsg("");
    // If msg is string, it will be the message for secret-wasm.
    // So, try to decrypt.
    // But, if this msg is not encrypted via Keplr, Keplr cannot decrypt it.
    // TODO: Handle the error case. If an error occurs, rather than rejecting the signing, it informs the user that Keplr cannot decrypt it and allows the user to choose.
    if (typeof msg === "string") {
      (async () => {
        try {
          if (!requestedContext) throw new Error("missing_requested_context");
          requestedContext.validate();
          let cipherText = Buffer.from(Buffer.from(msg, "base64"));
          // Msg is start with 32 bytes nonce and 32 bytes public key.
          const nonce = cipherText.slice(0, 32);
          cipherText = cipherText.slice(64);

          const keplr = await accountStore
            .getAccount(requestedContext.chainId)
            .getKeplr();
          if (!keplr) {
            throw new Error("Can't get the keplr API");
          }

          requestedContext.validate();
          if (cancelled) return;
          const enigmaUtils = keplr.getEnigmaUtils(requestedContext.chainId);
          let plainText = Buffer.from(
            await enigmaUtils.decrypt(cipherText, nonce)
          );
          // Remove the contract code hash.
          plainText = plainText.slice(64);

          requestedContext.validate();
          if (cancelled) return;
          setDetailsMsg(
            JSON.stringify(JSON.parse(plainText.toString()), null, 2)
          );
          setWarningMsg("");
        } catch {
          if (cancelled) return;
          try {
            requestedContext?.validate();
          } catch {
            return;
          }
          setWarningMsg(
            intl.formatMessage({
              id: "sign.list.message.wasm/MsgExecuteContract.content.warning.secret-wasm.failed-decryption",
            })
          );
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [accountStore, requestedContext, intl, msg]);

  return (
    <div>
      {isOpen ? (
        <React.Fragment>
          <pre style={{ width: "280px", color: "var(--font-secondary)" }}>
            {isOpen ? detailsMsg : ""}
          </pre>
          {warningMsg ? <div>{warningMsg}</div> : null}
        </React.Fragment>
      ) : null}
      <Button
        size="sm"
        style={{ float: "right", marginRight: "6px" }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();

          toggleOpen();
        }}
      >
        {isOpen
          ? intl.formatMessage({
              id: "sign.list.message.wasm.button.close",
            })
          : intl.formatMessage({
              id: "sign.list.message.wasm.button.details",
            })}
      </Button>
    </div>
  );
});

// eslint-disable-next-line @typescript-eslint/ban-types
export const UnknownMsgView: FunctionComponent<{ msg: object }> = ({ msg }) => {
  const prettyMsg = useMemo(() => {
    try {
      return yaml.dump(msg);
    } catch (e) {
      console.log(e);
      return "Failed to decode the msg";
    }
  }, [msg]);

  return (
    <div>
      <pre style={{ width: "280px", color: "var(--font-secondary)" }}>
        {prettyMsg}
      </pre>
    </div>
  );
};
