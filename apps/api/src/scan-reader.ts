import { fork } from "node:child_process";
import type { AmsFiles } from "./files.js";
import { fileHash } from "./files.js";
import { documentText, isPicture, PAGE_BREAK, unread, type DocumentText } from "./document-text.js";
import { HEIC, heicToJpeg } from "./heic.js";
import type { AmsRepository } from "./repository.js";
import type { ScanMessage } from "./scan-text.js";

const PAGE_MS = 60_000;
const START_MS = 60_000;
/** One file's turn. A long scan continues on its next turn, so others aren't kept waiting. */
const TURN_MS = 45_000;

export type ScanOutcome = {
  pages: Map<number, { text: string | null; blank: boolean; unopened?: true }>;
  /** unavailable: the engine never started, which says nothing about the file. */
  end: "done" | "stopped" | "broke" | "unavailable";
};
export function recognizePages(
  bytes: Buffer,
  pages: number[],
  options: {
    until?: number;
    pageMs?: number;
    stopped?: () => boolean;
    /** The file is a JPEG or PNG, not a PDF. */
    picture?: boolean;
  } = {},
): Promise<ScanOutcome> {
  const { until = Infinity, pageMs = PAGE_MS, stopped, picture } = options;
  return new Promise((resolve) => {
    const found: ScanOutcome["pages"] = new Map();
    let ready = false;
    const child = fork(new URL("./scan-text.js", import.meta.url), [], {
      env: {},
      execArgv: ["--max-old-space-size=512"],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let timer: NodeJS.Timeout;
    const finish = (end: ScanOutcome["end"]) => {
      clearTimeout(timer);
      clearInterval(watch);
      child.removeAllListeners();
      child.on("error", () => {});
      child.kill("SIGKILL");
      resolve({ pages: found, end });
    };
    const wait = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(ready ? "broke" : "unavailable"), ms);
    };
    const watch = setInterval(() => {
      if (stopped?.()) finish("stopped");
    }, 250);
    wait(START_MS);
    child.on("error", () => finish(ready ? "broke" : "unavailable"));
    child.on("exit", () =>
      finish(found.size === pages.length ? "done" : ready ? "broke" : "unavailable"),
    );
    child.on("message", (message: ScanMessage) => {
      if ("ready" in message) ready = true;
      else {
        found.set(message.page, {
          text: message.text,
          blank: message.blank,
          ...(message.unopened ? { unopened: true as const } : {}),
        });
        if (found.size === pages.length) return finish("done");
        if (Date.now() > until) return finish("stopped");
      }
      wait(pageMs);
    });
    child.send({ bytes, pages, picture }, (error) => {
      if (error) finish("unavailable");
    });
  });
}

/** Adds what was recognized to a file's text. Pages not reached stay pending. */
export function withRecognized(before: DocumentText, found: ScanOutcome["pages"]): DocumentText {
  // A photo nobody could look at is not a photo without words.
  if (before.picture && found.get(1)?.unopened) return unread("failed", 1);
  const texts = before.text ? before.text.split(PAGE_BREAK) : [];
  const { pending, recognized, unreadable } = before.scan;
  while (texts.length < Math.max(0, ...pending)) texts.push("");
  const next = { pending: [] as number[], recognized: [...recognized], unreadable: [...unreadable] };
  for (const number of pending) {
    const page = found.get(number);
    if (!page) next.pending.push(number);
    else if (page.text) {
      texts[number - 1] = `${texts[number - 1]} ${page.text}`;
      next.recognized.push(number);
    } else if (!page.blank) next.unreadable.push(number);
  }
  while (texts.length < before.keptPages) texts.push("");
  return documentText(texts, before.pages, {
    scan: next,
    picture: before.picture,
    // Pages the first reading never got to are still missing.
    complete: before.keptPages >= before.pages,
  });
}

/**
 * Recognizes scanned pages and photos among files that have been read, the longest waiting first. Each
 * file gets one turn. Safe to stop at any time: what was recognized is saved per turn.
 */
export async function recognizeWaitingScans(input: {
  repository: AmsRepository;
  files: AmsFiles;
  tenantId: string;
  deadline: number;
  limit?: number;
  stopped?: () => boolean;
  recognize?: typeof recognizePages;
}) {
  const { repository, files, tenantId, stopped } = input;
  const recognize = input.recognize ?? recognizePages;
  let pages = 0;
  const waiting = await repository.scansToRead(tenantId, new Date().toISOString(), input.limit ?? 5);
  for (const { document, text, attempts } of waiting) {
    if (Date.now() > input.deadline || stopped?.()) break;
    const { data } = document;
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();
    let bytes: Buffer;
    try {
      bytes = await files.get(data.storageKey);
      if (fileHash(bytes) !== data.sha256) throw new Error("The file changed.");
    } catch {
      await repository.saveScanText(tenantId, document.id, text, {
        attempts,
        retryAt: later(60 * 60_000),
      });
      continue;
    }
    const photo = data.mediaType === HEIC ? await heicToJpeg(bytes) : { jpeg: bytes };
    // People are waiting for theirs. This one keeps its place.
    if ("failed" in photo && photo.failed === "busy") break;
    const outcome: ScanOutcome =
      "jpeg" in photo
        ? await recognize(photo.jpeg, text.scan.pending, {
            until: Math.min(input.deadline, Date.now() + TURN_MS),
            stopped,
            picture: isPicture(document),
          })
        : { pages: new Map(), end: "broke" };
    if (outcome.end === "unavailable") {
      console.error("Text recognition could not start, so scans and photos stay unread. It will be retried.");
      break;
    }
    const found = new Map(outcome.pages);
    let failures = 0;
    if (outcome.end === "broke") {
      const [stuck] = text.scan.pending.filter((page) => !found.has(page));
      // The same page twice: leave it out so the rest of the file can go on.
      failures = found.size ? 1 : attempts + 1;
      if (failures >= 2 && stuck) {
        found.set(stuck, { text: null, blank: false, unopened: true });
        failures = 0;
      }
    }
    pages += outcome.pages.size;
    await repository.saveScanText(tenantId, document.id, withRecognized(text, found), {
      attempts: failures,
      // Behind the files that are already waiting.
      retryAt: later(0),
    });
  }
  return pages;
}
