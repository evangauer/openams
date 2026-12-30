import net from "node:net";
import { once } from "node:events";
import type { PortalUpload } from "@openams/contracts";
import { portalDeadline } from "./portal-deadline.js";

export type PortalScan = {
  status: "clean" | "infected";
  engine: string;
  /** Why ClamAV refused a file in which it found no virus. */
  reason?: PortalUpload["reason"];
};
export interface PortalScanner {
  scan(bytes: Buffer): Promise<PortalScan>;
}

/** Only these reach the client. The name of a virus stays with the scanner. */
const refusal = (reason: unknown): Pick<PortalScan, "reason"> =>
  reason === "encrypted" || reason === "limits" ? { reason } : {};

/** Scanner connections carry bytes only, never names, tenants or object paths. */
export function portalScannerFromEnv(
  env: NodeJS.ProcessEnv,
  authorize?: (audience: string) => Promise<string>,
): PortalScanner | undefined {
  if (env.AMS_PORTAL_UPLOADS_ENABLED !== "1") return undefined;
  if (env.AMS_PORTAL_SCANNER_URL) {
    if (!authorize)
      throw new Error("Remote scanning requires service authentication.");
    return createRemotePortalScanner({
      url: env.AMS_PORTAL_SCANNER_URL,
      authorize,
    });
  }
  const host = env.AMS_PORTAL_CLAMD_HOST || "127.0.0.1";
  const port = Number(env.AMS_PORTAL_CLAMD_PORT || "3310");
  if (
    !["127.0.0.1", "::1"].includes(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new Error(
      "Portal scanning requires a loopback ClamD sidecar address.",
    );
  return createPortalScanner({ host, port });
}

/** The remote service must have an isolated identity without data or secret access. */
export function createRemotePortalScanner(options: {
  url: string;
  authorize: (audience: string) => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}): PortalScanner {
  const url = new URL(options.url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error(
      "Remote scanner requires a canonical HTTPS service origin.",
    );
  return {
    async scan(bytes) {
      if (!bytes.length || bytes.length > 20 * 1024 * 1024)
        throw new Error("Invalid scan size.");
      const controller = new AbortController();
      try {
        return await portalDeadline(async () => {
          const authorization = await options.authorize(url.origin);
          if (!/^Bearer [A-Za-z0-9._~-]{1,8192}$/.test(authorization))
            throw new Error("Scanner authentication unavailable.");
          const response = await (options.fetch ?? fetch)(
            new URL("/scan", url),
            {
              method: "POST",
              headers: {
                authorization,
                "content-type": "application/octet-stream",
              },
              body: new Uint8Array(bytes),
              redirect: "error",
              signal: controller.signal,
            },
          );
          if (!response.ok || !response.body)
            throw new Error("Scanner unavailable.");
          const reader = response.body.getReader();
          let output = Buffer.alloc(0);
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              output = Buffer.concat([output, value]);
              if (output.length > 4096)
                throw new Error("Invalid scanner response.");
            }
          } finally {
            await reader.cancel();
          }
          const result = JSON.parse(output.toString("utf8")) as Record<
            string,
            unknown
          >;
          const built =
            typeof result.signatureTime === "string"
              ? Date.parse(result.signatureTime)
              : NaN;
          const age = (options.now ?? Date.now)() - built;
          if (
            !Number.isFinite(age) ||
            age < -3600000 ||
            age > 72 * 3600000 ||
            typeof result.engine !== "string" ||
            !/^[0-9][0-9A-Za-z.-]*\/[0-9]+$/.test(result.engine) ||
            !["clean", "infected"].includes(String(result.status))
          )
            throw new Error("Invalid or stale scanner result.");
          return {
            status: result.status as "clean" | "infected",
            engine: result.engine,
            ...(result.status === "infected" ? refusal(result.reason) : {}),
          };
        }, options.timeoutMs ?? 45000);
      } catch {
        throw new Error("Scanner unavailable or did not approve this file.");
      } finally {
        controller.abort();
      }
    },
  };
}

export function createPortalScanner(options: {
  host: string;
  port: number;
  timeoutMs?: number;
  now?: () => number;
}): PortalScanner {
  const request = async (command: "VERSION" | "INSTREAM", bytes?: Buffer) => {
    const socket = net.createConnection({
      host: options.host,
      port: options.port,
    });
    const cancelled = new AbortController();
    const response = new Promise<string>((resolve, reject) => {
      let output = Buffer.alloc(0),
        finished = false;
      const stop = (error?: Error, value?: string) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        cancelled.abort();
        socket.destroy();
        if (error) reject(error);
        else resolve(value!);
      };
      const timer = setTimeout(
        () => stop(new Error("Scanner timed out.")),
        options.timeoutMs ?? 45000,
      );
      socket.on("error", () => stop(new Error("Scanner unavailable.")));
      socket.on("end", () =>
        stop(new Error("Scanner response was incomplete.")),
      );
      socket.on("data", (chunk) => {
        output = Buffer.concat([
          output,
          typeof chunk === "string" ? Buffer.from(chunk) : chunk,
        ]);
        if (output.length > 4096) {
          stop(new Error("Invalid scanner response."));
          return;
        }
        const end = output.indexOf(0);
        if (end >= 0) stop(undefined, output.subarray(0, end).toString("utf8"));
      });
      socket.once("connect", () => {
        void (async () => {
          socket.write(`z${command}\0`);
          if (bytes) {
            for (let offset = 0; offset < bytes.length; offset += 65536) {
              const chunk = bytes.subarray(offset, offset + 65536);
              const length = Buffer.alloc(4);
              length.writeUInt32BE(chunk.length);
              if (!socket.write(Buffer.concat([length, chunk])))
                await once(socket, "drain", { signal: cancelled.signal });
            }
            socket.write(Buffer.alloc(4));
          }
        })().catch(() => stop(new Error("Scanner unavailable.")));
      });
    });
    return response;
  };
  return {
    async scan(bytes) {
      if (!bytes.length || bytes.length > 20 * 1024 * 1024)
        throw new Error("Invalid scan size.");
      const version = await request("VERSION");
      const match = version.match(
        /^ClamAV ([0-9][0-9A-Za-z.-]*)\/(\d+)\/(.{10,100})$/,
      );
      const built = match ? Date.parse(`${match[3]} UTC`) : NaN;
      const age = (options.now ?? Date.now)() - built;
      if (
        !match ||
        !Number.isFinite(built) ||
        age < -3600000 ||
        age > 72 * 3600000
      )
        throw new Error("Scanner signatures are stale or unavailable.");
      const answer = await request("INSTREAM", bytes);
      if (answer === "stream: OK")
        return { status: "clean", engine: `${match[1]}/${match[2]}` };
      const found = /^stream: (.{1,200}) FOUND$/.exec(answer);
      if (found)
        return {
          status: "infected",
          engine: `${match[1]}/${match[2]}`,
          ...refusal(
            found[1].startsWith("Heuristics.Encrypted.")
              ? "encrypted"
              : found[1].startsWith("Heuristics.Limits.Exceeded")
                ? "limits"
                : undefined,
          ),
        };
      throw new Error("Scanner did not approve this file.");
    },
  };
}
