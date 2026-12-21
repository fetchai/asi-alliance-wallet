import React, { useLayoutEffect, useRef, useState } from "react";
import { AnimatedQRCode } from "@keystonehq/animated-qr";
import { Scan, ScanType } from "../../pages/keystone/scan";
import { KeystoneUR } from "../../utils/keystone";
import style from "../../pages/keystone/style.module.scss";

export class KeystoneQRCancelled extends Error {}

interface ScanAttempt {
  request: KeystoneUR;
  validate: () => void;
  resolve: (response: KeystoneUR) => void;
  reject: (error: unknown) => void;
}

export function useKeystoneQRApproval() {
  const active = useRef<ScanAttempt>();
  const mounted = useRef(false);
  const [attempt, setAttempt] = useState<ScanAttempt>();
  const [scanning, setScanning] = useState(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const pending = active.current;
      active.current = undefined;
      pending?.reject(new KeystoneQRCancelled());
    };
  }, []);

  const assertMounted = () => {
    if (!mounted.current) throw new KeystoneQRCancelled();
  };

  const scanQRCode = (request: KeystoneUR, validate: () => void) =>
    new Promise<KeystoneUR>((resolve, reject) => {
      assertMounted();
      validate();
      if (active.current) throw new Error("Keystone QR scan already active");
      const pending = { request, validate, resolve, reject };
      active.current = pending;
      setScanning(false);
      setAttempt(pending);
    });

  const finish = (pending: ScanAttempt, response?: KeystoneUR) => {
    if (active.current !== pending) return;
    active.current = undefined;
    setAttempt(undefined);
    try {
      if (!response) throw new KeystoneQRCancelled();
      pending.validate();
      pending.resolve(response);
    } catch (error) {
      pending.reject(error);
    }
  };

  const dialog = attempt && (
    <section aria-label="Sign with Keystone" className={style["page"]}>
      {scanning ? (
        <Scan
          type={ScanType.SignCosmos}
          onChange={async (response) => finish(attempt, response)}
          onBack={() => finish(attempt)}
        />
      ) : (
        <React.Fragment>
          <p>Scan this request with your Keystone device.</p>
          <AnimatedQRCode
            type={attempt.request.type}
            cbor={attempt.request.cbor}
            options={{ size: 210 }}
          />
          <button type="button" onClick={() => setScanning(true)}>
            Scan signature
          </button>
        </React.Fragment>
      )}
      <button type="button" onClick={() => finish(attempt)}>
        Cancel Keystone signing
      </button>
    </section>
  );

  return { assertMounted, dialog, scanQRCode };
}
