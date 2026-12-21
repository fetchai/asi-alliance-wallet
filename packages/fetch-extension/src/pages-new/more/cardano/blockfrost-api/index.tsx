import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router";
import { BACKGROUND_PORT } from "@keplr-wallet/router";
import { InExtensionMessageRequester } from "@keplr-wallet/router-extension";
import {
  ClearBlockfrostCredentialsMsg,
  GetBlockfrostCredentialsMsg,
  GetBlockfrostCredentialsResponse,
  SetBlockfrostCredentialsMsg,
} from "@keplr-wallet/background";
import {
  getCardanoNetworkFromChainId,
  getRequestErrorMessage,
  mapBlockfrostCredentialsErrorMessage,
} from "../../../../utils/cardano-blockfrost";
import style from "./style.module.scss";

interface SettingsProps {
  chainId: string;
  unlocked: boolean;
}
/** Production content also exercised with the real extension requester in the native fixture. */
export const BlockfrostSettingsView: React.FC<SettingsProps> = (props) => (
  <BlockfrostCredentialsForm
    key={`${props.chainId}:${props.unlocked}`}
    {...props}
  />
);

const BlockfrostCredentialsForm: React.FC<SettingsProps> = ({
  chainId,
  unlocked,
}) => {
  const requester = useMemo(() => new InExtensionMessageRequester(), []);
  const network = useMemo(() => {
    try {
      return getCardanoNetworkFromChainId(chainId);
    } catch {
      return undefined;
    }
  }, [chainId]);
  const [credentials, setCredentials] =
    useState<GetBlockfrostCredentialsResponse>();
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [help, setHelp] = useState(false);
  const [confirmation, setConfirmation] = useState<
    { kind: "save"; enabled: boolean; projectId?: string } | { kind: "clear" }
  >();
  const active = useRef(true),
    request = useRef(0);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      ++request.current;
    };
  }, []);
  const load = async () => {
    if (!network) return;
    const token = ++request.current;
    try {
      const response = await requester.sendMessage(
        BACKGROUND_PORT,
        new GetBlockfrostCredentialsMsg(chainId, network)
      );
      if (!active.current || token !== request.current) return;
      // Retain metadata only. Full saved key is requested again solely for explicit copy.
      setCredentials(
        response.locked ? response : { ...response, projectId: undefined }
      );
      setProjectId("");
    } catch {
      if (active.current && token === request.current)
        setMessage("Could not load Blockfrost settings.");
    } finally {
      if (active.current && token === request.current) setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [chainId, network, requester]);
  const save = async (
    enabled: boolean,
    key?: string,
    allowUnverifiedSave = false
  ) => {
    if (!network || !unlocked || busy) return;
    if (enabled && !key?.trim() && !credentials?.hasCustomKey) {
      setMessage(
        "Enter a Blockfrost project ID before enabling your custom key."
      );
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await requester.sendMessage(
        BACKGROUND_PORT,
        new SetBlockfrostCredentialsMsg(
          chainId,
          network,
          enabled,
          key?.trim() || undefined,
          allowUnverifiedSave
        )
      );
      if (!active.current) return;
      setConfirmation(undefined);
      setProjectId("");
      setMessage("Blockfrost settings saved");
      await load();
    } catch (error) {
      if (!active.current) return;
      if (
        getRequestErrorMessage(error) ===
          "blockfrost_credentials_requires_confirmation" &&
        !allowUnverifiedSave
      )
        setConfirmation({ kind: "save", enabled, projectId: key });
      else {
        setConfirmation(undefined);
        setMessage(mapBlockfrostCredentialsErrorMessage(error));
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const clear = async () => {
    if (!network || !unlocked || busy) return;
    setBusy(true);
    setMessage("");
    try {
      await requester.sendMessage(
        BACKGROUND_PORT,
        new ClearBlockfrostCredentialsMsg(chainId, network)
      );
      if (!active.current) return;
      setConfirmation(undefined);
      setProjectId("");
      setMessage("Custom Blockfrost key removed");
      await load();
    } catch (error) {
      if (active.current) {
        setConfirmation(undefined);
        setMessage(mapBlockfrostCredentialsErrorMessage(error));
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const copy = async () => {
    if (!network || !unlocked || busy) return;
    const token = request.current;
    try {
      const response = await requester.sendMessage(
        BACKGROUND_PORT,
        new GetBlockfrostCredentialsMsg(chainId, network)
      );
      if (
        !active.current ||
        token !== request.current ||
        response.locked ||
        !response.projectId
      )
        return;
      await navigator.clipboard.writeText(response.projectId);
      if (active.current) setMessage("Blockfrost project ID copied");
    } catch {
      if (active.current) setMessage("Could not copy project ID");
    }
  };
  if (!network)
    return (
      <p>Switch to a Cardano network to manage Blockfrost API settings.</p>
    );
  const enabled =
    credentials && !credentials.locked ? credentials.useCustomKey : false;
  return (
    <section className={style["page"]} aria-label="Blockfrost API settings">
      <h1>Blockfrost API</h1>
      <p className={style["intro"]}>
        Use the built-in key or your own Blockfrost project ID for {network}.
      </p>
      {!unlocked || credentials?.locked ? (
        <p role="status">
          Unlock your wallet to view or change your Blockfrost API key.
        </p>
      ) : loading ? (
        <p>Loading settings...</p>
      ) : (
        <div className={style["controls"]}>
          {credentials &&
            !credentials.locked &&
            credentials.maskedProjectId && (
              <div>
                <p>
                  Saved Blockfrost project ID:{" "}
                  <span>{credentials.maskedProjectId}</span>
                </p>
                <button
                  type="button"
                  onClick={() => void copy()}
                  disabled={busy}
                >
                  Copy saved key
                </button>
                {!enabled && (
                  <p className={style["notice"]}>
                    A custom key is saved for this network but is not currently
                    used.
                  </p>
                )}
              </div>
            )}
          <label htmlFor="blockfrost-project-id">Blockfrost project ID</label>
          <input
            id="blockfrost-project-id"
            type="password"
            autoComplete="off"
            value={projectId}
            disabled={busy}
            onChange={(event) => {
              setProjectId(event.target.value);
              setMessage("");
            }}
            placeholder="Enter your Blockfrost project ID"
          />
          <label className={style["toggleRow"]}>
            <span>Use my Blockfrost key</span>
            <input
              type="checkbox"
              checked={enabled}
              disabled={busy}
              onChange={() => void save(!enabled, projectId || undefined)}
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(!!enabled, projectId || undefined)}
          >
            {busy ? "Saving..." : "Save"}
          </button>
          <button
            type="button"
            disabled={busy || !credentials?.hasCustomKey}
            onClick={() => setConfirmation({ kind: "clear" })}
          >
            Remove saved key
          </button>
        </div>
      )}
      {confirmation && unlocked && (
        <div
          role="alertdialog"
          aria-label={
            confirmation.kind === "save"
              ? "Save without online verification?"
              : "Remove custom Blockfrost key?"
          }
        >
          <p>
            {confirmation.kind === "save"
              ? "We could not verify this Blockfrost project ID online. Save it anyway only if you trust this key."
              : "This removes your saved key for this network and restores the built-in key when available."}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              confirmation.kind === "save"
                ? void save(confirmation.enabled, confirmation.projectId, true)
                : void clear()
            }
          >
            {confirmation.kind === "save" ? "Save anyway" : "Remove key"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setConfirmation(undefined);
              setProjectId("");
            }}
          >
            Cancel
          </button>
        </div>
      )}
      <button
        type="button"
        className={style["helpLink"]}
        onClick={() => setHelp(!help)}
      >
        How do I get a Blockfrost API key?
      </button>
      {help && (
        <p>
          Create a project at{" "}
          <a
            href="https://blockfrost.io"
            target="_blank"
            rel="noopener noreferrer"
          >
            blockfrost.io
          </a>{" "}
          for {network}. Your key is encrypted in this wallet. Only its masked
          version is shown; copy retrieves the full saved key.
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
};

export const CardanoBlockfrostApiPage = BlockfrostSettingsView;
/** Same navigation control mounted by the production More page and the native route proof. */
export const CardanoBlockfrostSettingsLink: React.FC = () => {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate("/more/cardano/blockfrost-api")}
    >
      Blockfrost API settings
    </button>
  );
};
