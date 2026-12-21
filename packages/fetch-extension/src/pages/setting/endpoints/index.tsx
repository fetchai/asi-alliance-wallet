import React, { FunctionComponent, useEffect, useState } from "react";
import { HeaderLayout } from "../../../layouts";

import { useNavigate } from "react-router";
import { observer } from "mobx-react-lite";
import { flowResult } from "mobx";
import type { NetworkAuthoritySnapshot } from "@keplr-wallet/background";
import { useStore } from "../../../stores";
import {
  Button,
  ButtonDropdown,
  DropdownItem,
  DropdownMenu,
  DropdownToggle,
} from "reactstrap";

import { Input } from "@components/form";
import style from "./style.module.scss";
import { useForm } from "react-hook-form";
import { useNotification } from "@components/notification";
import { useConfirm } from "@components/confirm";
import { isPureEvmChain } from "@utils/filters";
import { AlertExperimentalFeature } from "@components/alert-experimental-feature";
import { FormattedMessage, useIntl } from "react-intl";
import {
  checkRestConnectivity,
  checkRPCConnectivity,
  DifferentChainVersionError,
} from "@keplr-wallet/chain-validator";
import axios from "axios";

interface FormData {
  rpc: string;
  lcd: string;
}

export const SettingEndpointsPage: FunctionComponent = observer(() => {
  const navigate = useNavigate();
  const intl = useIntl();
  const notification = useNotification();
  const confirm = useConfirm();

  const { chainStore } = useStore();
  const [requestedChainId, setRequestedChainId] = useState(
    chainStore.current.chainId
  );

  const selectedChainInfo = chainStore.hasChain(requestedChainId)
    ? chainStore.getChain(requestedChainId)
    : chainStore.current;
  const {
    chainId: selectedChainId,
    rpc: committedRpc,
    rest: committedRest,
  } = selectedChainInfo;

  const [dropdownOpen, setOpen] = useState(false);
  const toggle = () => setOpen(!dropdownOpen);

  const {
    setValue,
    register,
    handleSubmit,
    formState: { errors },
    watch,
  } = useForm<FormData>({
    defaultValues: {
      rpc: "",
      lcd: "",
    },
  });
  useEffect(() => {
    setValue("rpc", committedRpc);
    setValue("lcd", committedRest);
  }, [committedRpc, committedRest, selectedChainId, setValue]);

  const [isLoading, setIsLoading] = useState(false);
  const isEvm = isPureEvmChain(selectedChainInfo);

  const showEndpointWarning = (content: string) => {
    notification.push({
      type: "warning",
      placement: "top-center",
      duration: 5,
      content,
      canDelete: true,
      transition: { duration: 0.25 },
    });
  };

  const selectAfterEndpointCommit = async (
    projectionApplied: boolean,
    expectedSelection: NetworkAuthoritySnapshot
  ) => {
    if (!projectionApplied) {
      showEndpointWarning(
        "Endpoints were updated. The wallet view is still refreshing."
      );
      return false;
    }
    try {
      await chainStore.selectChain(selectedChainId, expectedSelection);
      return true;
    } catch {
      showEndpointWarning(
        "Endpoints were updated, but the network selection could not be confirmed."
      );
      return false;
    }
  };

  return (
    <HeaderLayout
      showChainName={false}
      canChangeChainInfo={false}
      smallTitle={true}
      alternativeTitle={intl.formatMessage({
        id: "setting.endpoints",
      })}
      onBackButton={() => {
        navigate(-1);
      }}
    >
      <div className={style["container"]}>
        <div className={style["innerTopContainer"]}>
          <ButtonDropdown isOpen={dropdownOpen} toggle={toggle}>
            <DropdownToggle
              caret
              disabled={isLoading}
              style={{ boxShadow: "none" }}
            >
              {selectedChainInfo.chainName}
            </DropdownToggle>
            <DropdownMenu>
              <div className={style["dropdownWrapper"]}>
                {chainStore.chainInfos.map((chainInfo) => {
                  return (
                    <DropdownItem
                      key={chainInfo.chainId}
                      disabled={isLoading}
                      onClick={(e) => {
                        e.preventDefault();

                        setRequestedChainId(chainInfo.chainId);
                      }}
                    >
                      {chainInfo.chainName}
                    </DropdownItem>
                  );
                })}
              </div>
            </DropdownMenu>
          </ButtonDropdown>
          <div style={{ flex: 1 }} />
          {selectedChainId !== "eip155:1" && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
              }}
            >
              <Button
                color="primary"
                size="sm"
                disabled={isLoading}
                onClick={async (e) => {
                  e.preventDefault();

                  const expectedSelection = chainStore.selectionSnapshot;
                  setIsLoading(true);

                  try {
                    const outcome = await flowResult(
                      chainStore.resetChainEndpoints(selectedChainId)
                    );
                    await selectAfterEndpointCommit(
                      outcome === "applied",
                      expectedSelection
                    );
                  } catch {
                    showEndpointWarning(
                      "Could not reset endpoints. Please try again."
                    );
                  } finally {
                    setIsLoading(false);
                  }
                }}
              >
                <FormattedMessage id="setting.endpoints.button.reset" />
              </Button>
            </div>
          )}
        </div>
        {selectedChainId === "eip155:1" ? (
          <div style={{ padding: "20px", textAlign: "center" }}>
            <img
              src={require("../../../public/assets/img/icons8-lock.svg")}
              alt="locked"
              style={{ height: "60px" }}
            />
            <p style={{ marginTop: "20px" }}>
              Cannot edit endpoint node for this network.
            </p>
          </div>
        ) : (
          <form
            className={style["formContainer"]}
            onSubmit={handleSubmit(async (data) => {
              const expectedSelection = chainStore.selectionSnapshot;
              setIsLoading(true);
              let rpcConnSuccess = false;
              try {
                try {
                  if (isEvm) {
                    const response = await axios.post(
                      data.rpc,
                      {
                        jsonrpc: "2.0",
                        id: 1,
                        method: "eth_chainId",
                        params: [],
                      },
                      { timeout: 5000 }
                    );

                    if (response.status !== 200 || !response.data.result) {
                      throw new Error(
                        "The rpc seems to be invalid. Please recheck the RPC url provided"
                      );
                    }

                    const chainId = parseInt(response.data.result, 16);
                    if (selectedChainId !== chainId.toString()) {
                      throw new Error(
                        "The rpc seems to be invalid. Please recheck the RPC url provided"
                      );
                    }
                  } else {
                    await checkRPCConnectivity(selectedChainId, data.rpc);
                    rpcConnSuccess = true;
                    await checkRestConnectivity(selectedChainId, data.lcd);
                  }
                } catch (e) {
                  if (
                    // In the case of this error, the chain version is different.
                    // It gives a warning and handles it if the user wants.
                    e instanceof DifferentChainVersionError
                  ) {
                    if (
                      !(await confirm.confirm({
                        paragraph: `The ${
                          rpcConnSuccess ? "LCD" : "RPC"
                        } endpoint of the node might have different version with the registered chain. Do you want to proceed?`,
                      }))
                    ) {
                      return;
                    }
                  } else {
                    notification.push({
                      type: "warning",
                      placement: "top-center",
                      duration: 5,
                      content: e.message,
                      canDelete: true,
                      transition: {
                        duration: 0.25,
                      },
                    });
                    return;
                  }
                }

                const outcome = await flowResult(
                  chainStore.setChainEndpoints(
                    selectedChainId,
                    data.rpc,
                    data.lcd
                  )
                );
                if (
                  await selectAfterEndpointCommit(
                    outcome === "applied",
                    expectedSelection
                  )
                ) {
                  navigate("/");
                }
              } catch {
                showEndpointWarning(
                  "Could not save endpoints. Please try again."
                );
              } finally {
                setIsLoading(false);
              }
            })}
          >
            <Input
              label="RPC"
              error={errors.rpc && errors.rpc.message}
              {...register("rpc", {
                required: "RPC endpoint is required",
                validate: (value: string) => {
                  try {
                    const url = new URL(value);
                    if (url.protocol !== "http:" && url.protocol !== "https:") {
                      return `Unsupported protocol: ${url.protocol}`;
                    }
                  } catch {
                    return "Invalid url";
                  }
                },
              })}
            />
            {!isEvm && (
              <Input
                label="LCD"
                error={errors.lcd && errors.lcd.message}
                {...register("lcd", {
                  required: "LCD endpoint is required",
                  validate: (value: string) => {
                    try {
                      const url = new URL(value);
                      if (
                        url.protocol !== "http:" &&
                        url.protocol !== "https:"
                      ) {
                        return `Unsupported protocol: ${url.protocol}`;
                      }
                    } catch {
                      return "Invalid url";
                    }
                  },
                })}
              />
            )}
            <div style={{ flex: 1 }} />
            <AlertExperimentalFeature />
            <Button
              type="submit"
              color="primary"
              block
              data-loading={isLoading}
              disabled={
                isLoading ||
                (committedRpc === watch("rpc") &&
                  committedRest === watch("lcd"))
              }
            >
              <FormattedMessage id="setting.endpoints.button.confirm" />
            </Button>
          </form>
        )}
      </div>
    </HeaderLayout>
  );
});
