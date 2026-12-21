import React, { FunctionComponent, useMemo } from "react";
import { observer } from "mobx-react-lite";
import { SignDocHelper } from "@keplr-wallet/hooks";

import { EthSignType } from "@keplr-wallet/types";
import { TextDecoder } from "text-encoding";
import { ScrollView, Text, ViewStyle } from "react-native";
import { useStyle } from "styles/index";
import { BlurBackground } from "components/new/blur-background/blur-background";

export const DataTab: FunctionComponent<{
  signDocHelper: SignDocHelper;
  ethSignType?: EthSignType;
}> = observer(({ signDocHelper, ethSignType }) => {
  const style = useStyle();
  const wrapper = signDocHelper.signDocWrapper;
  const json = signDocHelper.signDocJson;
  const content = useMemo(() => {
    if (
      ethSignType !== EthSignType.TRANSACTION ||
      wrapper?.mode !== "amino" ||
      wrapper.aminoSignDoc.msgs.length !== 1 ||
      wrapper.aminoSignDoc.msgs[0].type !== "sign/MsgSignData"
    ) {
      return JSON.stringify(json, undefined, 2);
    }

    const decoder = new TextDecoder();
    // Decode the base64 MsgSignData payload directly: calling the Buffer as
    // a template tag (`Buffer.from(...)```...`) was a TS2349 defect that
    // never produced the payload bytes. The tab shows exactly the requested
    // payload.
    const jsonStr = decoder.decode(
      Buffer.from(wrapper.aminoSignDoc.msgs[0].value.data, "base64")
    );
    return JSON.stringify(JSON.parse(jsonStr), undefined, 2);
  }, [wrapper, json, ethSignType]);

  return (
    <BlurBackground
      borderRadius={12}
      backgroundBlur={false}
      containerStyle={[
        style.flatten([
          "border-radius-8",
          "overflow-hidden",
          "margin-y-16",
        ]) as ViewStyle,
        { backgroundColor: "#f6f6f6" },
      ]}
    >
      <ScrollView
        indicatorStyle={"black"}
        nestedScrollEnabled={true}
        scrollEnabled={true}
        style={[
          style.flatten(["max-height-400"]) as ViewStyle,
          { overflow: "scroll" },
        ]}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
      >
        <Text style={style.flatten(["color-dark", "padding-12"]) as ViewStyle}>
          {content}
        </Text>
      </ScrollView>
    </BlurBackground>
  );
});
