declare module "*.svg" {
  const content: any;
  // eslint-disable-next-line import/no-default-export
  export default content;
}

declare module "react-native-markdown-view";

declare module "hypher";

declare module "hyphenation.en-us";

declare module "@env" {
  export const PROD_AMPLITUDE_API_KEY: string | undefined;
  export const DEV_AMPLITUDE_API_KEY: string | undefined;
  export const PROD_AUTH_CLIENT_ID: string | undefined;
  export const DEV_AUTH_CLIENT_ID: string | undefined;
  export const SENTRY_DSN: string | undefined;
}
