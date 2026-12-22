import { HEIC, heicToJpeg, jpegName } from "./heic.js";
import { AmsError } from "./repository.js";

type Filed = { name: string; mediaType: string };
/**
 * An emailed photo's longest side. A letter still reads clearly, and it fits a mailbox
 * that takes 2 MB of attachments.
 */
const EMAIL_SIDE = 2400;
/**
 * A filed document as it was. When asked for, a HEIC photo is a JPEG copy instead:
 * "jpeg" at full size, "email" as it is attached to an email.
 */
export async function documentCopy(document: Filed, bytes: Buffer, as: unknown) {
  if ((as !== "jpeg" && as !== "email") || document.mediaType !== HEIC)
    return { name: document.name, mediaType: document.mediaType, bytes };
  const result = await heicToJpeg(bytes, as === "email" ? { maxSide: EMAIL_SIDE } : {});
  if ("jpeg" in result)
    return { name: jpegName(document.name), mediaType: "image/jpeg", bytes: result.jpeg };
  if (result.failed === "busy")
    throw new AmsError(503, "photos_busy", "Several photos are being converted. Try again shortly.");
  throw new AmsError(
    422,
    "photo_not_converted",
    `“${document.name}” couldn’t be made into a JPEG. The original can still be downloaded.`,
  );
}
