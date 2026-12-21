import { parentPort, workerData } from "node:worker_threads";
import { getDocumentProxy } from "unpdf";

/*
 * Reads one PDF's text in a worker thread (document-text.ts sets its time and memory
 * limits). Pages are posted as they are read, so what was read survives a late failure.
 * The file is untrusted: nothing in it is run, and nothing is fetched for it.
 */
export type PdfTextMessage =
  | { pages: number }
  | { page: string }
  | { done: true }
  | { error: "locked" | "invalid" };

/** Forms hold what was typed into them apart from the page's own text. */
function fieldText(annotation: Record<string, unknown>): string {
  if (annotation.subtype !== "Widget" || annotation.hidden || annotation.password) return "";
  const value = annotation.fieldValue;
  if (annotation.fieldType === "Tx" || annotation.fieldType === "Ch")
    return [value].flat().filter((item) => typeof item === "string").join(", ");
  return "";
}
async function read(port: NonNullable<typeof parentPort>) {
  const post = (message: PdfTextMessage) => port.postMessage(message);
  const { bytes, maxPages } = workerData as { bytes: Uint8Array; maxPages: number };
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), {
      disableFontFace: true,
      useSystemFonts: false,
      stopAtErrors: false,
      verbosity: 0,
    });
  } catch (error) {
    post({ error: (error as Error)?.name === "PasswordException" ? "locked" : "invalid" });
    return;
  }
  post({ pages: pdf.numPages });
  for (let number = 1; number <= Math.min(pdf.numPages, maxPages); number++) {
    let text = "";
    try {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      for (const item of content.items)
        if ("str" in item) text += item.str + (item.hasEOL ? "\n" : "");
      for (const annotation of await page.getAnnotations()) {
        const value = fieldText(annotation);
        if (value) text += `\n${value}`;
      }
      page.cleanup();
    } catch {
      // One damaged page doesn't lose the others: it counts as a page without text.
    }
    post({ page: text });
  }
  post({ done: true });
}
if (parentPort) await read(parentPort);
