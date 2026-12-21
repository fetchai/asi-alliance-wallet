import React, { FunctionComponent, useEffect, useMemo, useState } from "react";
import { useInteractionInfo } from "@hooks/interaction";
import { ButtonV2 } from "@components-v2/buttons/button";
import { observer } from "mobx-react-lite";
import { useStore } from "../../stores";
import style from "./style.module.scss";
import { EmptyLayout } from "@layouts/empty-layout";
import { FormattedMessage } from "react-intl";
import { handleExternalInteractionWithNoProceedNext } from "@utils/side-panel";
import { useNavigate } from "react-router";
import {
  prepareViewingKeyRequest,
  assertViewingKeyRequestCurrent,
} from "./prepare-viewing-key-request";
import { captureRequestedOwner } from "../../utils/requested-chain";

export const Secret20ViewingKeyAccessPage: FunctionComponent = observer(() => {
  const { chainStore, permissionStore, keyRingStore } = useStore();
  const waiting = permissionStore.waitingSecret20ViewingKeyAccessPermissions[0];
  const validateOwner = useMemo(
    () => captureRequestedOwner(keyRingStore),
    [waiting?.id, keyRingStore]
  );
  useEffect(() => validateOwner.observe(), [validateOwner]);
  try {
    const request = prepareViewingKeyRequest(chainStore.chainInfos, waiting);
    validateOwner();
    return (
      <RequestedViewingKeyPage
        key={request.id}
        request={request}
        validateOwner={validateOwner}
      />
    );
  } catch (error) {
    return (
      <ViewingKeyRequestError
        key={waiting?.id ?? "missing"}
        id={waiting?.id}
        chainIds={waiting?.data.chainIds ?? []}
        validateOwner={validateOwner}
        message={(error as Error).message}
      />
    );
  }
});
const ViewingKeyRequestError: FunctionComponent<{
  id?: string;
  chainIds: readonly string[];
  validateOwner: () => void;
  message: string;
}> = observer(({ id, chainIds, validateOwner, message }) => {
  const { permissionStore } = useStore();
  const navigate = useNavigate();
  const [captured] = useState(() => ({
    id,
    chainIds: chainIds.slice(),
    validateOwner,
  }));
  const reject = async (navigateAfter: boolean) => {
    try {
      captured.validateOwner();
    } catch {
      return;
    }
    if (!captured.id) return;
    const waiting =
      permissionStore.waitingSecret20ViewingKeyAccessPermissions[0];
    if (
      !waiting ||
      waiting.id !== captured.id ||
      waiting.data.chainIds.length !== captured.chainIds.length ||
      waiting.data.chainIds.some(
        (chain, index) => chain !== captured.chainIds[index]
      )
    )
      return;
    await permissionStore.actOnViewingKeyRequest(
      captured.id,
      captured.chainIds,
      false,
      captured.validateOwner,
      (proceedNext) => {
        if (
          !navigateAfter ||
          proceedNext ||
          permissionStore.waitingSecret20ViewingKeyAccessPermissions.some(
            (item) => item.id !== captured.id
          )
        )
          return;
        if (interactionInfo.interaction && !interactionInfo.interactionInternal)
          handleExternalInteractionWithNoProceedNext();
        else navigate("/", { replace: true });
      }
    );
  };
  const interactionInfo = useInteractionInfo({
    onUnmount: () => {
      void reject(false);
    },
    onWindowClose: () => {
      void reject(false);
    },
  });
  return (
    <div role="alert">
      {message}
      <button
        disabled={!captured.id}
        onClick={() => {
          void reject(true);
        }}
      >
        Reject request
      </button>
    </div>
  );
});

const RequestedViewingKeyPage: FunctionComponent<{
  request: {
    readonly id: string;
    readonly requestedChainId: string;
    readonly contractAddress: string;
    readonly chainInfo: ReturnType<typeof useStore>["chainStore"]["current"];
  };
  validateOwner: () => void;
}> = observer(({ request: initialRequest, validateOwner }) => {
  const [request] = useState(() => initialRequest);
  const { permissionStore } = useStore();
  const navigate = useNavigate();
  const validate = () => {
    validateOwner();
    assertViewingKeyRequestCurrent(
      request,
      permissionStore.waitingSecret20ViewingKeyAccessPermissions[0]
    );
  };
  let valid = true;
  try {
    validate();
  } catch {
    valid = false;
  }
  const waiting = permissionStore.waitingSecret20ViewingKeyAccessPermissions[0];
  const interactionInfo = useInteractionInfo({
    onUnmount: async () => {
      try {
        validate();
      } catch {
        return;
      }
      await permissionStore.actOnViewingKeyRequest(
        request.id,
        request.requestedChainId,
        false,
        validate,
        () => {}
      );
    },
  });
  const act = async (approve: boolean) => {
    try {
      validate();
    } catch {
      return;
    }
    await permissionStore.actOnViewingKeyRequest(
      request.id,
      request.requestedChainId,
      approve,
      validate,
      (proceedNext) => {
        if (
          proceedNext ||
          permissionStore.waitingSecret20ViewingKeyAccessPermissions.some(
            (item) => item.id !== request.id
          )
        )
          return;
        if (interactionInfo.interaction && !interactionInfo.interactionInternal)
          handleExternalInteractionWithNoProceedNext();
        else if (!approve)
          window.history.length > 1 ? navigate(-1) : navigate("/");
      }
    );
  };
  const host = (waiting?.data.origins ?? [])
    .map((origin) => {
      try {
        return new URL(origin).host;
      } catch {
        return "Unknown";
      }
    })
    .join(",");
  return (
    <EmptyLayout
      className={style["emptyLayout"]}
      style={{ height: "100%", paddingTop: "80px" }}
    >
      <div className={style["container"]}>
        <h1 className={style["header"]}>
          <FormattedMessage id="access.viewing-key.title" />
        </h1>
        <p>{request.chainInfo.chainName}</p>
        <p className={style["paragraph"]}>
          <FormattedMessage
            id="access.viewing-key.paragraph"
            values={{
              host,
              contractAddress: request.contractAddress,
              b: (...chunks: any) => <b>{chunks}</b>,
            }}
          />
        </p>
        <div className={style["permission"]}>
          <FormattedMessage id="access.viewing-key.permission.title" />
        </div>
        <ul>
          <li>
            <FormattedMessage id="access.viewing-key.permission.secret" />
          </li>
        </ul>
        <div className={style["buttons"]}>
          <ButtonV2
            disabled={!valid}
            onClick={async (event: any) => {
              event.preventDefault();
              await act(false);
            }}
            text={<FormattedMessage id="access.viewing-key.button.reject" />}
          />
          <ButtonV2
            variant="dark"
            disabled={!valid}
            onClick={async (event: any) => {
              event.preventDefault();
              await act(true);
            }}
            text={<FormattedMessage id="access.viewing-key.button.approve" />}
          />
        </div>
      </div>
    </EmptyLayout>
  );
});
