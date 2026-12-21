import React, {
  createContext,
  FunctionComponent,
  PropsWithChildren,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { ModalBody, Modal } from "reactstrap";

import { ConfirmDialog } from "./dialog";

import style from "./style.module.scss";

export interface ConfirmOptions {
  img?: React.ReactElement;
  title?: string;
  paragraph: string;

  yes?: string;
  no?: string;
  hideNoButton?: boolean;
}

const ConfirmContext = createContext<
  | {
      confirm: (options: ConfirmOptions) => Promise<boolean>;
    }
  | undefined
>(undefined);

export const ConfirmProvider: FunctionComponent<PropsWithChildren> = ({
  children,
}) => {
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  const [currentConfirm, setCurrentConfirm] = useState<
    (ConfirmOptions & { resolve: () => void; reject: () => void }) | null
  >(null);

  const pendingReject = useRef<(() => void) | null>(null);
  const confirm = useCallback((options: ConfirmOptions): Promise<boolean> => {
    pendingReject.current?.();

    return new Promise<boolean>((resolve) => {
      const settle = (confirmed: boolean) => {
        if (pendingReject.current !== reject) return;

        pendingReject.current = null;
        setIsDialogOpen(false);
        resolve(confirmed);
      };
      const reject = () => settle(false);
      pendingReject.current = reject;
      setCurrentConfirm({ ...options, resolve: () => settle(true), reject });
      setIsDialogOpen(true);
    });
  }, []);

  const clearCurrentConfirm = useCallback(() => {
    if (!pendingReject.current) setCurrentConfirm(null);
  }, []);

  return (
    <ConfirmContext.Provider
      value={useMemo(() => {
        return { confirm };
      }, [confirm])}
    >
      <Modal
        isOpen={isDialogOpen}
        centered
        fade={false}
        className={style["modalDialog"]}
        backdropClassName={style["modalBackdrop"]}
        onClosed={clearCurrentConfirm}
      >
        <ModalBody className={style["modal"]}>
          <ConfirmDialog
            img={currentConfirm?.img}
            title={currentConfirm?.title}
            paragraph={
              currentConfirm?.paragraph
                ? currentConfirm.paragraph
                : "Unexpected. Something is wrong."
            }
            yes={currentConfirm?.yes}
            no={currentConfirm?.no}
            hideNoButton={currentConfirm?.hideNoButton}
            onConfirm={currentConfirm?.resolve}
            onReject={currentConfirm?.reject}
          />
        </ModalBody>
      </Modal>
      {children}
    </ConfirmContext.Provider>
  );
};

/**
 * Confirm method returns `true` or `false` asynchronously.
 * Please note that this request does not allow nesting.
 */
export function useConfirm() {
  const state = useContext(ConfirmContext);
  if (!state) throw new Error("You probably forgot to use ConfirmProvider");
  return state;
}
