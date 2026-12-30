import { fork } from "node:child_process";
import { AMS_CERTIFICATE_FIELDS, type AmsData } from "@openams/contracts";
import type { PdfAnswer, PdfWork } from "./certificate-pdf.js";
import { AmsError } from "./repository.js";
/** How many PDFs are drawn at once, and how many more may wait for their turn. */
const [AT_ONCE, IN_LINE] = [2, 8];
let active = 0;
const line: (() => void)[] = [];
const busy = () =>
  new AmsError(
    503,
    "renderer_busy",
    "The PDF renderer is busy. Retry shortly.",
  );
async function turn() {
  if (active < AT_ONCE) {
    active++;
    return;
  }
  if (line.length >= IN_LINE) throw busy();
  await new Promise<void>((resolve) => line.push(resolve));
}
/** Hands the place to whoever is next, or gives it up. */
const done = () => {
  const next = line.shift();
  if (next) next();
  else active--;
};
/**
 * What to do with the PDF: fill a certificate or an application, check an upload, or
 * number a form's fields.
 */
type Purpose = "certificate" | "application" | "upload" | "numbered";
export async function processCertificatePdf(
  bytes: Buffer,
  fields?: Record<string, string | boolean>,
  purpose: Purpose = "certificate",
): Promise<{
  fields: (AmsData<"certificatetemplates">["fields"][number] & {
    page?: number;
    required?: boolean;
    protected?: boolean;
  })[];
  bytes?: Uint8Array;
}> {
  await turn();
  try {
    return await new Promise((resolve, reject) => {
      // A form that needs too much memory ends this process. In a thread, which has a
      // limit too, it could end the server.
      const child = fork(new URL("./certificate-pdf.js", import.meta.url), [], {
        env: {},
        execArgv: ["--max-old-space-size=128"],
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const stop = () => {
        clearTimeout(timer);
        child.removeAllListeners();
        child.on("error", () => {});
        child.kill("SIGKILL");
      };
      const refuse = (message: string, code = "invalid_template") => {
        stop();
        reject(new AmsError(422, code, message));
      };
      const unavailable = () => {
        stop();
        reject(busy());
      };
      const timer = setTimeout(
        () =>
          refuse(
            "This PDF took too long to process. Use a simpler template.",
            "renderer_stopped",
          ),
        10_000,
      );
      child.on("error", unavailable);
      child.on("exit", () =>
        refuse(
          "This PDF could not be processed within the renderer limits.",
          "renderer_stopped",
        ),
      );
      child.on("message", (message: PdfAnswer) => {
        if ("error" in message) return refuse(message.error);
        stop();
        resolve(message.result);
      });
      const work: PdfWork = {
        bytes,
        fields,
        application: purpose === "application",
        upload: purpose === "upload",
        numbered: purpose === "numbered",
        maxFields: purpose === "application" ? 700 : AMS_CERTIFICATE_FIELDS,
      };
      child.send(work, (error) => {
        if (error) unavailable();
      });
    });
  } finally {
    done();
  }
}
