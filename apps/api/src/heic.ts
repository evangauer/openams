import { fork } from "node:child_process";
import type { HeicMessage } from "./heic-jpeg.js";

export const HEIC = "image/heic";
const BRANDS = ["heic", "heix", "heim", "heis"];
/** Whether a file says it is a HEIC photo: its first box lists the kinds it can be read as. */
export function isHeic(bytes: Buffer) {
  if (bytes.length < 16 || bytes.toString("latin1", 4, 8) !== "ftyp") return false;
  const end = Math.min(bytes.readUInt32BE(0), bytes.length, 256);
  for (let at = 8; at + 4 <= end; at += 4)
    if (at !== 12 && BRANDS.includes(bytes.toString("latin1", at, at + 4))) return true;
  return false;
}

let last: Promise<unknown> = Promise.resolve();
/**
 * A HEIC photo as a JPEG, for people and programs that can't open one. The filed photo
 * stays as it is. The copy has none of its hidden details, such as where it was taken.
 * One at a time: each takes hundreds of megabytes while it is opened.
 */
export function heicToJpeg(bytes: Buffer, timeoutMs = 30_000) {
  const next = last.then(() => convert(bytes, timeoutMs));
  last = next;
  return next;
}
function convert(bytes: Buffer, timeoutMs: number) {
  return new Promise<{ jpeg: Buffer } | { failed: "memory" | "photo" | "stopped" }>((resolve) => {
    const child = fork(new URL("./heic-jpeg.js", import.meta.url), [], {
      env: {},
      execArgv: ["--max-old-space-size=256"],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const finish = (result: Parameters<typeof resolve>[0]) => {
      clearTimeout(timer);
      child.removeAllListeners();
      child.on("error", () => {});
      child.kill("SIGKILL");
      resolve(result);
    };
    const timer = setTimeout(() => finish({ failed: "stopped" }), timeoutMs);
    child.on("error", () => finish({ failed: "stopped" }));
    child.on("exit", () => finish({ failed: "stopped" }));
    child.on("message", (message: HeicMessage) =>
      finish("jpeg" in message ? { jpeg: Buffer.from(message.jpeg) } : message),
    );
    child.send({ bytes }, (error) => {
      if (error) finish({ failed: "stopped" });
    });
  });
}
