/**
 * How a client's request for a certificate reads in its conversation, and what staff can
 * take back out of it. Staff check every part before a certificate is made.
 */
export const certificateRequestText = (request: {
  holder: string;
  address: string;
  neededBy: string;
}) =>
  `Certificate holder: ${request.holder}\nHolder address: ${request.address}\nNeeded by: ${request.neededBy}`;

/** "1 Sample Plaza, Suite 2, Albany, NY 12207", on one line or several, in its parts. */
function addressParts(text: string) {
  const parts = text
    .split(/[\n,]/)
    .map((part) => part.trim())
    .filter((part) => part && !/^(usa?|united states)$/i.test(part));
  // "Albany" and "NY 12207", or both as one part.
  const [, city, state, postalCode] =
    /^(?:(.+?)\s+)?([a-z]{2})\s+(\d{5}(?:-\d{4})?)$/i.exec(parts.at(-1) ?? "") ??
    [];
  const street = state ? parts.slice(0, -1) : [parts.join(", ").slice(0, 200)];
  const town = city ?? (state ? street.pop() : "");
  return {
    line1: street[0] ?? "",
    line2: street.slice(1).join(", "),
    city: town ?? "",
    state: state?.toUpperCase() ?? "",
    postalCode: postalCode ?? "",
    country: "US" as const,
  };
}
/** Who a certificate request is for, or nothing when it isn't one. */
export function requestedHolder(body: string) {
  const [, holderName, address] =
    /^Certificate holder: (.+)\nHolder address: ([\s\S]*?)\nNeeded by: /.exec(
      body.replace(/\r/g, ""),
    ) ?? [];
  return holderName
    ? {
        holderName: holderName.trim(),
        holderAddress: addressParts(address),
      }
    : undefined;
}
