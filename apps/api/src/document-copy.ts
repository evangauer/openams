import { HEIC, heicToJpeg, jpegName } from "./heic.js";
import { AmsError } from "./repository.js";

type Filed = { name: string; mediaType: string };
/** A filed document as it was, or a HEIC photo's JPEG copy when that was asked for. */
export async function documentCopy(document: Filed, bytes: Buffer, as: unknown) {
  if (as !== "jpeg" || document.mediaType !== HEIC)
    return { name: document.name, mediaType: document.mediaType, bytes };
  const result = await heicToJpeg(bytes);
  if ("jpeg" in result)
    return { name: jpegName(document.name), mediaType: "image/jpeg", bytes: result.jpeg };
  if (result.failed === "busy")
    throw new AmsError(503, "photos_busy", "Several photos are being converted. Try again shortly.");
  throw new AmsError(
    422,
    "photo_not_converted",
    `“${document.name}” couldn’t be made into a JPEG. Download the original instead.`,
  );
}
