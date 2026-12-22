import { createRequire } from "node:module";
import { constants, setPriority } from "node:os";
import { dirname, join } from "node:path";
import { MAX_PIXELS } from "./document-text.js";

/*
 * Recognizes the text in scanned pages and photos, in its own process (scan-reader.ts starts it
 * and sets its limits). Everything it needs is installed with OpenAMS: the engine and its
 * English data are local files and nothing is sent anywhere. The file is untrusted, so
 * this process gets none of the server's settings and is ended with each file.
 */
export type ScanRequest = {
  bytes: Uint8Array;
  pages: number[];
  /** The file is a JPEG or PNG, not a PDF. */
  picture?: boolean;
};
export type ScanMessage =
  | { ready: true }
  /** null: the page has no text the engine can make out. unopened: it couldn't be drawn. */
  | { page: number; text: string | null; blank: boolean; unopened?: true };

/** Enough for small print; more costs time and memory without finding more words. */
const DPI = 200;
/** A photo's longest side while it is read. Smaller ones, as sent by text, are enlarged. */
const PHOTO_SIDE = 2400;
/** Fewer words than this in a photo are more likely to be a pattern than writing. */
const PHOTO_WORDS = 3;
/** A photo of a roof or a yard has nothing to find, whichever way it is turned. */
const PHOTO_MS = 20_000;
/** Readable pages score 80 and up, a sideways page or a photo under 40. */
const CONFIDENT = 60;

if (process.send) {
  // People using OpenAMS come first.
  try {
    setPriority(constants.priority.PRIORITY_LOW);
  } catch {
    // Not every system allows it.
  }
  // The server stopped or gave up on this file.
  process.once("disconnect", () => process.exit(0));
  process.once("message", (request: ScanRequest) => {
    recognize(request).then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

async function recognize({ bytes, pages, picture: isPhoto }: ScanRequest) {
  const [{ createWorker }, canvas, { getDocumentProxy, renderPageAsImage }] =
    await Promise.all([
      import("tesseract.js"),
      import("@napi-rs/canvas"),
      import("unpdf"),
    ]);
  const data = createRequire(import.meta.url).resolve("@tesseract.js-data/eng/package.json");
  const engine = await createWorker("eng", 1, {
    langPath: join(dirname(data), "4.0.0_best_int"),
    gzip: true,
    cacheMethod: "none",
  });
  const post = (message: ScanMessage) =>
    new Promise<void>((resolve) => process.send!(message, () => resolve()));
  // From here on a failure is about this file, not the engine.
  await post({ ready: true });
  // Judges light and dark by what is nearby: a photo has shadows, and a table under the page.
  if (isPhoto)
    await engine.setParameters({ thresholding_method: "2" } as Parameters<typeof engine.setParameters>[0]);
  const pdf = isPhoto
    ? null
    : await getDocumentProxy(new Uint8Array(bytes), {
        disableFontFace: true,
        stopAtErrors: false,
        verbosity: 0,
      });
  /** The page as people see it, turned by quarter turns. */
  type Picture = Awaited<ReturnType<typeof canvas.loadImage>>;
  const turned = (picture: Picture, turn: number) => {
    const across = turn % 180 !== 0;
    const page = canvas.createCanvas(
      across ? picture.height : picture.width,
      across ? picture.width : picture.height,
    );
    const context = page.getContext("2d");
    context.translate(page.width / 2, page.height / 2);
    context.rotate((turn * Math.PI) / 180);
    context.drawImage(picture, -picture.width / 2, -picture.height / 2);
    return page.toBuffer("image/jpeg", 90);
  };
  const isBlank = (picture: Picture) => {
    const small = canvas.createCanvas(200, 260);
    const context = small.getContext("2d");
    context.drawImage(picture, 0, 0, 200, 260);
    const { data: pixels } = context.getImageData(0, 0, 200, 260);
    let marked = 0;
    for (let at = 0; at < pixels.length; at += 4)
      if (Math.min(pixels[at], pixels[at + 1], pixels[at + 2]) < 200) marked += 1;
    return marked === 0;
  };
  const read = async (image: Buffer) => {
    const { data: found } = await engine.recognize(image);
    return { text: found.text, confidence: found.confidence, words: found.text.match(/[\p{L}\p{N}]{2,}/gu)?.length ?? 0 };
  };
  const pageImage = async (number: number) =>
    Buffer.from(
      await renderPageAsImage(pdf!, number, {
        canvasImport: () => import("@napi-rs/canvas"),
        scale: DPI / 72,
        maxCanvasPixels: MAX_PIXELS,
        format: "jpeg",
        quality: 0.9,
      }),
    );
  /** Turned the way the camera was held, at reading size, on white where it is see-through. */
  const photoImage = async () => {
    const photo = await canvas.loadImage(Buffer.from(bytes));
    const scale = PHOTO_SIDE / Math.max(photo.width, photo.height);
    const page = canvas.createCanvas(
      Math.max(1, Math.round(photo.width * scale)),
      Math.max(1, Math.round(photo.height * scale)),
    );
    const context = page.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, page.width, page.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(photo, 0, 0, page.width, page.height);
    return page.toBuffer("image/jpeg", 90);
  };
  const enough = isPhoto ? PHOTO_WORDS : 1;
  // A stack is usually fed the same way round, so the last page's turn is tried first.
  let usual = 0;
  for (const number of pages) {
    let text: string | null = null;
    let blank = false;
    let opened = false;
    const started = Date.now();
    try {
      const jpeg = await (isPhoto ? photoImage() : pageImage(number));
      const picture = await canvas.loadImage(jpeg);
      opened = true;
      blank = isBlank(picture);
      for (const turn of blank ? [] : [usual, ...[0, 90, 270, 180].filter((t) => t !== usual)]) {
        const found = await read(turn ? turned(picture, turn) : jpeg);
        if (found.words >= enough && found.confidence >= CONFIDENT) {
          text = found.text;
          usual = turn;
          break;
        }
        // Turning a page with nothing on it to read won't find more.
        if (found.words < 3 || (isPhoto && Date.now() - started > PHOTO_MS)) break;
      }
    } catch {
      // This page can't be drawn. The others may be.
    }
    await post({ page: number, text, blank, ...(opened ? {} : { unopened: true as const }) });
  }
}
