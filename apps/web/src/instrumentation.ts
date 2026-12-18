export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkConnectedAppConfig } = await import("./lib/server/connected-apps");
    checkConnectedAppConfig();
  }
}
