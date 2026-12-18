import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
// Isolated from ~/.openams/local and the normal AMS ports. No cloud credentials.
const child = spawn(
  process.execPath,
  [fileURLToPath(new URL("./dev.mjs", import.meta.url))],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      AMS_PORTAL_LOCAL_ENABLED: "1",
      AMS_LOCAL_DIRECTORY:
        process.env.AMS_LOCAL_DIRECTORY ||
        fileURLToPath(new URL("../.local/portal", import.meta.url)),
      AMS_WEB_PORT: process.env.AMS_WEB_PORT || "4600",
      AMS_LOCAL_PORT: process.env.AMS_LOCAL_PORT || "4610",
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => {
  process.exitCode = code ?? 0;
});
