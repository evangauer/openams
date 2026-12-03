export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { connectedAppSettings } = await import("./lib/server/connected-apps");
    connectedAppSettings();
  }
}
