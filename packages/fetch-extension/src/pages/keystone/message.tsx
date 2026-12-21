import React from "react";
import { Button } from "reactstrap";
import style from "./style.module.scss";
import errorIcon from "../../public/assets/svg/error.svg";

interface Props {
  type?: "error";
  onClose(): void;
  children: any;
}

export function Message({ type, onClose, children }: Props) {
  return (
    <div className={style["modal"]}>
      <div className={style["modalContent"]}>
        {type && (
          <img
            className={style["messageIcon"]}
            src={errorIcon}
            height="64"
            alt=""
          />
        )}
        <div className={style["messageContent"]}>{children}</div>
        <Button
          className={style["messageButton"]}
          color="primary"
          block
          onClick={onClose}
        >
          OK
        </Button>
      </div>
    </div>
  );
}
