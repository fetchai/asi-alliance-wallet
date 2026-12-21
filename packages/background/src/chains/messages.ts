import { KeplrError, Message } from "@keplr-wallet/router";
import {
  ChainInfo,
  ChainInfoWithoutEndpoints,
  ModularChainInfo,
} from "@keplr-wallet/types";
import { ROUTE } from "./constants";
import { ChainInfoWithCoreTypes } from "./types";
import type {
  NetworkAuthoritySnapshot,
  NetworkConfigurationSnapshot,
} from "./authority";

/** Internal atomic registry + committed selection, preserving every modular family. */
export type NetworkProjection = NetworkConfigurationSnapshot & {
  selection: NetworkAuthoritySnapshot;
  chainInfos: ChainInfoWithCoreTypes[];
  modularChainInfos: ModularChainInfo[];
};

export class GetNetworkProjectionMsg extends Message<NetworkProjection> {
  static type() {
    return "get-network-projection";
  }

  validateBasic(): void {}

  route(): string {
    return ROUTE;
  }

  type(): string {
    return GetNetworkProjectionMsg.type();
  }
}

/** Internal selection command; resolves only with the durable authority ACK. */
export class SelectSelectedChainMsg extends Message<NetworkAuthoritySnapshot> {
  static type() {
    return "select-selected-chain";
  }

  constructor(
    public readonly chainId: string,
    public readonly expectedSelection?: NetworkAuthoritySnapshot
  ) {
    super();
  }

  validateBasic(): void {
    if (!nonempty(this.chainId)) {
      throw new Error("Chain info not set");
    }
    const expected = this.expectedSelection;
    if (
      expected !== undefined &&
      (!record(expected) ||
        !nonempty(expected.chainId) ||
        !integer(expected.revision, 1))
    ) {
      throw new Error("Invalid expected network selection");
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return SelectSelectedChainMsg.type();
  }
}

/** Public concurrency precondition only; never signing authorization. */
export type SignSwitchOwnerStamp = {
  bootId: string;
  vaultId: string;
  accountIndex: number;
  identityRevision: number;
  vaultSessionEpoch: number;
};
export type SignSwitchContext = {
  selection: NetworkAuthoritySnapshot;
  owner: SignSwitchOwnerStamp;
};
export type SignSwitchExpectedTicket = {
  draftId: string;
  chainId: string;
  authorityRevision: number;
};
export type SignSwitchSelectionResult =
  | { status: "not_current" }
  | ({ status: "selected" } & SignSwitchContext)
  | { status: "selected_context_revoked"; selection: NetworkAuthoritySnapshot };

const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown, minimum: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
export function validateSignSwitchOwner(
  value: unknown
): asserts value is SignSwitchOwnerStamp {
  if (
    !record(value) ||
    !nonempty(value["bootId"]) ||
    !nonempty(value["vaultId"]) ||
    !integer(value["accountIndex"], 0) ||
    value["accountIndex"] >= 0x80000000 ||
    !integer(value["identityRevision"], 0) ||
    !integer(value["vaultSessionEpoch"], 0)
  )
    throw Error("Invalid sign switch owner");
}
export function sameSignSwitchOwner(
  a: SignSwitchOwnerStamp,
  b: SignSwitchOwnerStamp
): boolean {
  return (
    a.bootId === b.bootId &&
    a.vaultId === b.vaultId &&
    a.accountIndex === b.accountIndex &&
    a.identityRevision === b.identityRevision &&
    a.vaultSessionEpoch === b.vaultSessionEpoch
  );
}
export class GetSignSwitchContextMsg extends Message<SignSwitchContext> {
  static type() {
    return "get-sign-switch-context";
  }
  validateBasic(): void {}
  route(): string {
    return ROUTE;
  }
  type(): string {
    return GetSignSwitchContextMsg.type();
  }
}
export class SelectSelectedChainIfCurrentMsg extends Message<SignSwitchSelectionResult> {
  static type() {
    return "select-selected-chain-if-current";
  }
  constructor(
    public readonly chainId: string,
    public readonly expectedSelection: NetworkAuthoritySnapshot,
    public readonly expectedOwner: SignSwitchOwnerStamp,
    public readonly mode: "select" | "compensate" = "select",
    public readonly expectedTicket?: SignSwitchExpectedTicket
  ) {
    super();
  }
  validateBasic(): void {
    const selection = this.expectedSelection;
    if (
      !nonempty(this.chainId) ||
      !record(selection) ||
      !nonempty(selection.chainId) ||
      !integer(selection.revision, 1) ||
      (this.mode !== "select" && this.mode !== "compensate")
    )
      throw Error("Invalid sign switch selection");
    validateSignSwitchOwner(this.expectedOwner);
    const ticket = this.expectedTicket;
    if (this.mode === "compensate") {
      if (
        !record(ticket) ||
        !nonempty(ticket.draftId) ||
        ticket.chainId !== selection.chainId ||
        ticket.authorityRevision !== selection.revision
      )
        throw Error("Invalid sign switch compensation ticket");
    } else if (ticket !== undefined)
      throw Error("Unexpected sign switch ticket");
  }
  route(): string {
    return ROUTE;
  }
  type(): string {
    return SelectSelectedChainIfCurrentMsg.type();
  }
}

export class IssueSignSwitchTicketMsg extends Message<{ ok: true }> {
  public static type() {
    return "issue-sign-switch-ticket";
  }

  constructor(
    public readonly interactionId: string,
    public readonly chainId: string
  ) {
    super();
  }

  validateBasic(): void {
    if (!this.interactionId) {
      throw new Error("interactionId not set");
    }
    if (!this.chainId) {
      throw new Error("chainId not set");
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return IssueSignSwitchTicketMsg.type();
  }
}

/** Query whether the sign switch ticket is still valid for this interaction. */
export class GetSignSwitchTicketValidMsg extends Message<{ valid: boolean }> {
  public static type() {
    return "get-sign-switch-ticket-valid";
  }

  constructor(
    public readonly interactionId: string,
    public readonly expectedChainId: string
  ) {
    super();
  }

  validateBasic(): void {
    if (!this.interactionId) {
      throw new Error("interactionId not set");
    }
    if (!this.expectedChainId) {
      throw new Error("expectedChainId not set");
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return GetSignSwitchTicketValidMsg.type();
  }
}

/** Drop ticket (supersede / undo after CTA ACK). */
export class ClearSignSwitchTicketMsg extends Message<{ ok: true }> {
  public static type() {
    return "clear-sign-switch-ticket";
  }

  constructor(public readonly interactionId?: string) {
    super();
  }

  validateBasic(): void {
    // noop — clear all or matching id
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return ClearSignSwitchTicketMsg.type();
  }
}

export class SetSelectedChainMsg extends Message<void> {
  public static type() {
    return "set-selected-chain";
  }

  constructor(public readonly chainId: string) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new Error("Chain info not set");
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return SetSelectedChainMsg.type();
  }
}

export class SwitchNetworkByChainIdMsg extends Message<void> {
  public static type() {
    return "switch-network-by-chainid";
  }

  constructor(public readonly chainId: string) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new Error("network is empty");
    }
  }

  override approveExternal(): boolean {
    return true;
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return SwitchNetworkByChainIdMsg.type();
  }
}

export class PingMsg extends Message<void> {
  public static type() {
    return "keplr-ping";
  }

  validateBasic(): void {
    // noop
  }

  route(): string {
    return ROUTE;
  }

  override approveExternal(): boolean {
    return true;
  }

  type(): string {
    return PingMsg.type();
  }
}

export class GetChainInfosWithCoreTypesMsg extends Message<{
  chainInfos: ChainInfoWithCoreTypes[];
  modulrChainInfos: ModularChainInfo[];
}> {
  public static type() {
    return "get-chain-infos-with-core-types";
  }

  validateBasic(): void {
    // noop
  }

  override approveExternal(): boolean {
    return true;
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return GetChainInfosWithCoreTypesMsg.type();
  }
}

export class GetChainInfosWithoutEndpointsMsg extends Message<{
  chainInfos: ChainInfoWithoutEndpoints[];
}> {
  public static type() {
    return "get-chain-infos-without-endpoints";
  }

  validateBasic(): void {
    // noop
  }

  override approveExternal(): boolean {
    return true;
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return GetChainInfosWithoutEndpointsMsg.type();
  }
}

export class GetChainInfoWithoutEndpointsMsg extends Message<{
  chainInfo: ChainInfoWithoutEndpoints | undefined;
}> {
  public static type() {
    return "get-chain-info-without-endpoints";
  }

  constructor(public readonly chainId: string) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new KeplrError("chains", 101, "Chain id not set");
    }
  }

  override approveExternal(): boolean {
    return true;
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return GetChainInfoWithoutEndpointsMsg.type();
  }
}

export class SuggestChainInfoMsg extends Message<void> {
  public static type() {
    return "suggest-chain-info";
  }

  constructor(public readonly chainInfo: ChainInfo) {
    super();
  }

  validateBasic(): void {
    if (!this.chainInfo) {
      throw new KeplrError("chains", 100, "Chain info not set");
    }
  }

  override approveExternal(): boolean {
    return true;
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return SuggestChainInfoMsg.type();
  }
}

export class NeedSuggestChainInfoInteractionMsg extends Message<boolean> {
  public static type() {
    return "need-suggest-chain-info-interaction";
  }

  constructor(public readonly chainInfo: ChainInfo) {
    super();
  }

  validateBasic(): void {
    if (!this.chainInfo) {
      throw new KeplrError("chains", 100, "Chain info not set");
    }
  }

  override approveExternal(): boolean {
    return true;
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return NeedSuggestChainInfoInteractionMsg.type();
  }
}

export class RemoveSuggestedChainInfoMsg extends Message<{
  chainInfos: ChainInfoWithCoreTypes[];
  modularChainInfos: ModularChainInfo[];
}> {
  public static type() {
    return "remove-suggested-chain-info";
  }

  constructor(public readonly chainId: string) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new KeplrError("chains", 101, "Chain id not set");
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return RemoveSuggestedChainInfoMsg.type();
  }
}

export class SetChainEndpointsMsg extends Message<{
  chainInfos: ChainInfoWithCoreTypes[];
  modularChainInfos: ModularChainInfo[];
}> {
  public static type() {
    return "set-chain-endpoints";
  }

  constructor(
    public readonly chainId: string,
    public readonly rpc: string | undefined,
    public readonly rest: string | undefined,
    public readonly evmRpc: string | undefined
  ) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new Error("Empty chain id");
    }

    if (this.rpc) {
      // Make sure that rpc is valid url form
      const url = new URL(this.rpc);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(`RPC has invalid protocol: ${url.protocol}`);
      }
    }
    if (this.rest) {
      // Make sure that rest is valid url form
      const url = new URL(this.rest);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(`LCD has invalid protocol: ${url.protocol}`);
      }
    }
    if (this.evmRpc) {
      // Make sure that evm rpc is valid url form
      const url = new URL(this.evmRpc);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(`EVM RPC has invalid protocol: ${url.protocol}`);
      }
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return SetChainEndpointsMsg.type();
  }
}

export class ClearChainEndpointsMsg extends Message<{
  chainInfos: ChainInfoWithCoreTypes[];
  modularChainInfos: ModularChainInfo[];
}> {
  public static type() {
    return "clear-chain-endpoints";
  }

  constructor(public readonly chainId: string) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new Error("Empty chain id");
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return ClearChainEndpointsMsg.type();
  }
}

export class GetChainOriginalEndpointsMsg extends Message<{
  rpc: string;
  rest?: string;
  evmRpc?: string;
}> {
  public static type() {
    return "get-chain-original-endpoints";
  }

  constructor(public readonly chainId: string) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new Error("Empty chain id");
    }
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return GetChainOriginalEndpointsMsg.type();
  }
}

export class ClearAllSuggestedChainInfosMsg extends Message<void> {
  public static type() {
    return "clear-all-suggested-chain-infos";
  }

  constructor() {
    super();
  }

  validateBasic(): void {
    //noop
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return ClearAllSuggestedChainInfosMsg.type();
  }
}

export class ClearAllChainEndpointsMsg extends Message<void> {
  public static type() {
    return "clear-all-chain-endpoints";
  }

  constructor() {
    super();
  }

  validateBasic(): void {
    //noop
  }

  route(): string {
    return ROUTE;
  }

  type(): string {
    return ClearAllChainEndpointsMsg.type();
  }
}

export class GetNetworkMsg extends Message<ChainInfoWithCoreTypes | undefined> {
  public static type() {
    return "current-network-msg";
  }

  constructor() {
    super();
  }

  override approveExternal(): boolean {
    return true;
  }

  validateBasic(): void {
    //noop
  }

  route(): string {
    return "chains";
  }

  type(): string {
    return GetNetworkMsg.type();
  }
}
