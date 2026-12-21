import type { AmsDocumentTextInfo, AmsPage } from "@openams/contracts";

export type FileTexts = AmsPage<unknown>["texts"];

export const RECOGNIZED =
  "Recognized from a scan, so it may contain mistakes. Check the page itself.";

/** Why a PDF's own text may not have been searched, or only in part. */
export function fileTextNote(info: AmsDocumentTextInfo | undefined) {
  if (!info) return "";
  if (info.pendingPages)
    return `Scan: ${info.pendingPages} of ${info.pages} page${info.pages === 1 ? "" : "s"} still to be recognized.`;
  switch (info.state) {
    case "waiting":
      return "Not read yet. Only its name and description were searched.";
    case "no_text":
      return "No readable text, usually because it is a scan or a photo.";
    case "locked":
      return "Password-protected, so its text can’t be searched.";
    case "failed":
      return "This file couldn’t be read.";
    case "partial":
      return `${info.readPages} of ${info.pages} pages have searchable text.`;
    default:
      return info.recognizedPages && !info.passage?.recognized
        ? "Includes text recognized from scanned pages."
        : "";
  }
}
/** What a document search covered, so a missing result isn't taken for a missing file. */
export function searchedInside(page: {
  unordered?: boolean;
  unsearched?: AmsPage<unknown>["unsearched"];
}) {
  const files = (count: number) => `${count.toLocaleString("en-US")} PDF${count === 1 ? "" : "s"}`;
  const { waiting = 0, scans = 0, incomplete = 0 } = page.unsearched ?? {};
  return [
    "Searches names, descriptions and the text inside PDFs.",
    page.unordered && "Text inside your older PDFs isn’t searched until they are indexed.",
    waiting && `${files(waiting)} still to be read.`,
    scans &&
      `${scans.toLocaleString("en-US")} scan${scans === 1 ? "" : "s"} still to be recognized.`,
    incomplete &&
      `${files(incomplete)} can’t be searched fully (unreadable pages, locked or very long files).`,
  ]
    .filter(Boolean)
    .join(" ");
}
