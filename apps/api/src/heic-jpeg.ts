import { createRequire } from "node:module";
import { MAX_PIXELS } from "./document-text.js";

/*
 * Turns one iPhone photo (HEIC) into a JPEG, in its own process (heic.ts starts it and
 * sets its limits). The photo is untrusted, and opening it takes hundreds of megabytes
 * that are only given back when the process ends.
 */
export type HeicMessage = { jpeg: Uint8Array } | { failed: "memory" | "photo" };

/** A longer side is reduced: a 48-megapixel photo becomes one of 12. */
const MAX_SIDE = 6000;
/** Measured while opening one: about 340 MB for 12 megapixels. */
const BYTES_PER_PIXEL = 16;

interface HeifImage {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    done: (drawn: object | null) => void,
  ): void;
}
interface Heif {
  ready?: Promise<unknown>;
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
}

export type HeicRequest = {
  bytes: Uint8Array;
  /** The longest side the copy may have. */
  maxSide?: number;
};

async function convert({ bytes, maxSide = MAX_SIDE }: HeicRequest): Promise<HeicMessage> {
  const canvas = await import("@napi-rs/canvas");
  const heif = createRequire(import.meta.url)("libheif-js/wasm-bundle.js") as Heif;
  await heif.ready;
  const images = new heif.HeifDecoder().decode(bytes);
  // One file can also hold a burst, or the photo before it was edited.
  const photo = images.find((image) => image.is_primary()) ?? images[0];
  if (!photo) return { failed: "photo" };
  // Already turned the way the camera was held.
  const width = photo.get_width();
  const height = photo.get_height();
  if (!width || !height || width * height > MAX_PIXELS) return { failed: "photo" };
  // In a container, running out of memory would end the whole server.
  const limit = process.constrainedMemory();
  if (limit > 0 && limit < 2 ** 50 && process.availableMemory() < width * height * BYTES_PER_PIXEL)
    return { failed: "memory" };
  const data = new Uint8ClampedArray(width * height * 4);
  const drawn = await new Promise<object | null>((resolve) =>
    photo.display({ data, width, height }, resolve),
  );
  if (!drawn) return { failed: "photo" };

  // Averages squares of pixels in place, so no second copy is needed.
  const by = Math.ceil(Math.max(width, height) / MAX_SIDE);
  const across = Math.floor(width / by);
  const down = Math.floor(height / by);
  if (!across || !down) return { failed: "photo" };
  if (by > 1)
    for (let y = 0, to = 0; y < down; y++)
      for (let x = 0; x < across; x++)
        for (let channel = 0; channel < 4; channel++, to++) {
          let sum = 0;
          for (let dy = 0; dy < by; dy++)
            for (let dx = 0; dx < by; dx++)
              sum += data[((y * by + dy) * width + x * by + dx) * 4 + channel]!;
          data[to] = sum / (by * by);
        }
  const page = canvas.createCanvas(across, down);
  page
    .getContext("2d")
    .putImageData(new canvas.ImageData(data.subarray(0, across * down * 4), across, down), 0, 0);
  const scale = maxSide / Math.max(across, down);
  if (scale >= 1) return { jpeg: page.toBuffer("image/jpeg", 90) };
  const small = canvas.createCanvas(
    Math.max(1, Math.round(across * scale)),
    Math.max(1, Math.round(down * scale)),
  );
  const context = small.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(page, 0, 0, small.width, small.height);
  return { jpeg: small.toBuffer("image/jpeg", 85) };
}

if (process.send) {
  process.once("disconnect", () => process.exit(0));
  process.once("message", (request: HeicRequest) => {
    void convert(request)
      .catch((): HeicMessage => ({ failed: "photo" }))
      .then((message) => process.send!(message, () => process.exit(0)));
  });
}
