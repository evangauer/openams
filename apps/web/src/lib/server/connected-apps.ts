import { parseConnectedApps } from "../connected-apps";
import { configuredAppUrl } from "../request-origin";
import { connectedAppSigner } from "./connected-app-signing";

export function connectedAppSettings() {
  if (process.env.AMS_AUTH_MODE !== "firebase") return null;
  const appUrl = configuredAppUrl();
  const apps = parseConnectedApps(process.env.AMS_APPS, appUrl, process.env.NODE_ENV === "development");
  if (!apps.length) return null;
  return {
    apps,
    issuer: new URL(appUrl!).origin,
    signer: connectedAppSigner(process.env.AMS_APPS_SIGNING_KEY),
  };
}
