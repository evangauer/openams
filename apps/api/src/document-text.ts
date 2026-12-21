import { Worker } from "node:worker_threads";
import {
  searchExcerpt,
  searchWordMatches,
  searchWords,
  type AmsDocumentTextInfo,
  type AmsDocumentTextState,
  type AmsPage,
  type AmsRecord,
  type AmsSearchPassage,
} from "@openams/contracts";
import { fileHash, type AmsFiles } from "./files.js";
import type { PdfTextMessage } from "./pdf-text.js";
import { wordTokens, type AmsRepository } from "./repository.js";

/*
 * The words inside an agency's PDFs, for search. They are read from the stored file after
 * it is filed and kept beside the document's record, never in it: the record, its
 * revisions, its version and exports are the same whether or not a file has been read,
 * and the text can always be read again.
 */

/** Between pages in stored text. Text itself never contains it. */
export const PAGE_BREAK = "\f";
/** Both adapters keep at most this much of one file. Firestore's document limits set it. */
export const TEXT_LIMITS = { bytes: 500_000, tokens: 15_000, pages: 1_000 };
const MAX_ATTEMPTS = 4;
const PASSAGE = 240;

export interface DocumentText {
  state: Exclude<AmsDocumentTextState, "waiting">;
  /** Pages in the file, and how many of them the text covers. */
  pages: number;
  readPages: number;
  text: string;
  /** Pages the text goes up to. Fewer than `pages` when the file is too long. */
  keptPages: number;
  /** Page numbers whose words are in a picture (scan-reader.ts). */
  scan: { pending: number[]; recognized: number[]; unreadable: number[] };
}
export interface ScanToRead {
  document: AmsRecord<"documents">;
  text: DocumentText;
  attempts: number;
}
export interface DocumentToRead {
  document: AmsRecord<"documents">;
  attempts: number;
}
/** Only PDFs are read. Other files are found by name and description. */
export const isReadable = (document: AmsRecord) =>
  document.kind === "documents" &&
  (document as AmsRecord<"documents">).data.mediaType === "application/pdf";

/** Joins pages up to the limits, so the stored text and its index always cover the same words. */
export function documentText(
  pages: string[],
  total: number,
  options: { complete?: boolean; scan?: Partial<DocumentText["scan"]> } = {},
): DocumentText {
  const tokens = new Set<string>();
  const kept: string[] = [];
  let bytes = 0;
  const complete = options.complete !== false && pages.length >= total;
  let dropped = false;
  for (const raw of pages) {
    const page = raw
      .normalize("NFC")
      .replace(/\p{Surrogate}/gu, "")
      .replace(/\s+/gu, " ")
      .replace(/[\x00-\x1f\x7f]/g, "")
      .trim();
    const next = Buffer.byteLength(page) + 1;
    const added = wordTokens(searchWords(page)).filter((token) => !tokens.has(token));
    if (bytes + next > TEXT_LIMITS.bytes || tokens.size + added.length > TEXT_LIMITS.tokens) {
      dropped = true;
      break;
    }
    bytes += next;
    added.forEach((token) => tokens.add(token));
    kept.push(page);
  }
  const within = (numbers: number[] = []) => numbers.filter((number) => number <= kept.length);
  const scan = {
    pending: within(options.scan?.pending),
    recognized: within(options.scan?.recognized),
    unreadable: within(options.scan?.unreadable),
  };
  const missing = scan.pending.length + scan.unreadable.length;
  return {
    // Pages that are neither missing nor hold text are blank: nothing on them was missed.
    state:
      complete && !dropped && !missing
        ? "read"
        : !tokens.size && !dropped
          ? "no_text"
          : "partial",
    pages: total,
    readPages: kept.length - missing,
    text: tokens.size ? kept.join(PAGE_BREAK) : "",
    keptPages: kept.length,
    scan,
  };
}

const LETTER = "[\\p{L}\\p{N}]";
/** Whether text contains a searched word. Agrees with searchWordMatches, without splitting it. */
export function textHasWord(text: string, term: string): boolean {
  const whole = !searchWordMatches(term, `${term}x`);
  return new RegExp(`(?<!${LETTER})${term}${whole ? `(?!${LETTER})` : ""}`, "u").test(text);
}
export const foldedText = (text: string) => text.toLocaleLowerCase("en-US");

/** The page and sentence that answer a search best. undefined: only the name matched. */
export function searchPassage(text: string, search: string): AmsSearchPassage | undefined {
  const terms = searchWords(search);
  let best = { page: 0, found: 0, text: "" };
  text.split(PAGE_BREAK).forEach((page, index) => {
    const folded = foldedText(page);
    const found = terms.filter((term) => textHasWord(folded, term)).length;
    if (found > best.found) best = { page: index + 1, found, text: page };
  });
  return best.found
    ? { page: best.page, parts: searchExcerpt(best.text, search, PASSAGE) }
    : undefined;
}

/** What a search result says about one PDF. `found` is null while the file waits. */
export function documentTextInfo(
  found: DocumentText | null,
  search: string,
): AmsDocumentTextInfo {
  if (!found) return { state: "waiting", pages: 0, readPages: 0 };
  const passage = searchPassage(found.text, search);
  return {
    state: found.state,
    pages: found.pages,
    readPages: found.readPages,
    ...(found.scan.pending.length ? { pendingPages: found.scan.pending.length } : {}),
    ...(found.scan.recognized.length ? { recognizedPages: found.scan.recognized.length } : {}),
    ...(passage
      ? {
          passage: found.scan.recognized.includes(passage.page)
            ? { ...passage, recognized: true }
            : passage,
        }
      : {}),
  };
}

const unread = (state: "locked" | "failed", pages = 0): DocumentText => ({
  state,
  pages,
  readPages: 0,
  text: "",
  keptPages: 0,
  scan: { pending: [], recognized: [], unreadable: [] },
});

/** Without recognition nothing is on its way: pictures simply can't be searched. */
export function withoutRecognition<T>(page: AmsPage<T>): AmsPage<T> {
  const { texts, unsearched } = page;
  return {
    ...page,
    ...(texts
      ? {
          texts: Object.fromEntries(
            Object.entries(texts).map(([id, { pendingPages: _pending, ...info }]) => [id, info]),
          ),
        }
      : {}),
    ...(unsearched
      ? {
          unsearched: {
            waiting: unsearched.waiting,
            incomplete: unsearched.incomplete + (unsearched.scans ?? 0),
          },
        }
      : {}),
  };
}

/** null: the reader was interrupted and it is worth trying again. */
export async function readPdfText(
  bytes: Buffer,
  { timeoutMs = 30_000, lastTry = false } = {},
): Promise<DocumentText | null> {
  const pages: string[] = [];
  const pictures: number[] = [];
  let total = 0;
  let size = 0;
  const outcome = await new Promise<"done" | "locked" | "invalid" | "interrupted">(
    (resolve) => {
      const worker = new Worker(new URL("./pdf-text.js", import.meta.url), {
        workerData: { bytes, maxPages: TEXT_LIMITS.pages },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
        // The file is untrusted: its reader gets none of this process's settings.
        env: {},
        stdout: true,
        stderr: true,
      });
      const finish = (result: Parameters<typeof resolve>[0]) => {
        clearTimeout(timer);
        void worker.terminate();
        resolve(result);
      };
      const timer = setTimeout(() => finish("interrupted"), timeoutMs);
      worker.on("message", (message: PdfTextMessage) => {
        if ("pages" in message) total = message.pages;
        else if ("page" in message) {
          pages.push(message.page);
          if (message.picture) pictures.push(pages.length);
          size += message.page.length;
          // Past the limit nothing more would be kept.
          if (size > TEXT_LIMITS.bytes * 2) finish("done");
        } else finish("error" in message ? message.error : "done");
      });
      worker.once("error", () => finish("interrupted"));
      worker.once("exit", () => finish("interrupted"));
    },
  );
  if (outcome === "locked" || outcome === "invalid")
    return unread(outcome === "locked" ? "locked" : "failed");
  if (outcome === "interrupted") {
    if (!lastTry) return null;
    if (!pages.some((page) => page.trim())) return unread("failed", total);
  }
  return documentText(pages, total, {
    complete: outcome === "done",
    scan: { pending: pictures },
  });
}

/**
 * Reads files waiting to be read, oldest first, one at a time. Safe to repeat or to run
 * twice at once: the result depends only on the file. Stops at the deadline or limit.
 */
export async function readWaitingDocuments(input: {
  repository: AmsRepository;
  files: AmsFiles;
  tenantId: string;
  deadline: number;
  limit?: number;
  stopped?: () => boolean;
}) {
  const { repository, files, tenantId } = input;
  let read = 0;
  const waiting = await repository.documentsToRead(
    tenantId,
    new Date().toISOString(),
    input.limit ?? 25,
  );
  for (const { document, attempts } of waiting) {
    if (Date.now() > input.deadline || input.stopped?.()) break;
    const lastTry = attempts + 1 >= MAX_ATTEMPTS;
    const { data } = document;
    let result: DocumentText | null = null;
    try {
      const bytes = data.storageKey.startsWith(`ams-documents/${tenantId}/`)
        ? await files.get(data.storageKey)
        : null;
      result =
        bytes && fileHash(bytes) === data.sha256
          ? await readPdfText(bytes, { lastTry })
          : unread("failed");
    } catch {
      // The store didn't answer. Later, unless it never does.
      if (lastTry) result = unread("failed");
    }
    await repository.saveDocumentText(
      tenantId,
      document.id,
      result ?? {
        attempts: attempts + 1,
        retryAt: new Date(Date.now() + 5 * 60_000 * 4 ** attempts).toISOString(),
      },
    );
    read += 1;
  }
  return read;
}
