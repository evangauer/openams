import type { AmsDocumentTextInfo, AmsPage, AmsSearchPassage } from "@openams/contracts";

export type FileTexts = AmsPage<unknown>["texts"];

export const RECOGNIZED =
  "Recognized from a picture, so it may contain mistakes. Check the file itself.";
const isPhoto = (mediaType: unknown) => String(mediaType).startsWith("image/");
/** Where in a file the words were found. */
export const passagePlace = (passage: AmsSearchPassage, mediaType: unknown) =>
  isPhoto(mediaType)
    ? "In the photo"
    : isPaged(mediaType)
      ? pageOf(passage)
      : passage.sheet
        ? `Sheet “${passage.sheet}”`
        : mediaType === "message/rfc822"
          ? "In the email"
          : "In the file";
const isPaged = (mediaType: unknown) => !mediaType || mediaType === "application/pdf";
const pageOf = (passage: AmsSearchPassage) =>
  `Page ${passage.page}${passage.recognized ? " (scan)" : ""}`;

/** Why a file's own text may not have been searched, or only in part. */
export function fileTextNote(info: AmsDocumentTextInfo | undefined, mediaType?: unknown) {
  if (!info) return "";
  if (info.pendingPages && isPhoto(mediaType)) return "Photo: any words in it are still to be recognized.";
  if (info.pendingPages)
    return `Scan: ${info.pendingPages} of ${info.pages} page${info.pages === 1 ? "" : "s"} still to be recognized.`;
  switch (info.state) {
    case "waiting":
      return "Not read yet. Only its name and description were searched.";
    case "no_text":
      if (!isPhoto(mediaType) && !isPaged(mediaType))
        return "No text in this file. Pictures inside it aren’t read.";
      return "No readable text, usually because it is a scan or a photo.";
    case "no_words":
      return "A photo. No words could be made out in it.";
    case "locked":
      return "Password-protected, so its text can’t be searched.";
    case "failed":
      return "This file couldn’t be read.";
    case "partial":
      if (!isPaged(mediaType)) return "Only part of this file’s text can be searched.";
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
  const files = (count: number) => `${count.toLocaleString("en-US")} file${count === 1 ? "" : "s"}`;
  const { waiting = 0, scans = 0, pictures = 0, incomplete = 0 } = page.unsearched ?? {};
  // Without recognition there is no count of scans, and photos aren't looked into.
  const photos = page.unsearched?.scans !== undefined;
  return [
    `Searches names, descriptions and the text inside files${photos ? " and photos" : ""}.`,
    page.unordered && "Text inside your older files isn’t searched until they are indexed.",
    waiting && `${files(waiting)} still to be read.`,
    scans &&
      `${scans.toLocaleString("en-US")} scan${scans === 1 ? "" : "s"} or photo${scans === 1 ? "" : "s"} still to be recognized.`,
    pictures &&
      `No words could be made out in ${pictures.toLocaleString("en-US")} photo${pictures === 1 ? "" : "s"}.`,
    incomplete &&
      `${files(incomplete)} can’t be searched fully (${photos ? "" : "photos, scans, "}unreadable pages, locked or very long files).`,
  ]
    .filter(Boolean)
    .join(" ");
}
