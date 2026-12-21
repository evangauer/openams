import { readCsvRows, type CarrierDelivery } from "@openams/contracts";

export const deliveryHeaders = [
  "feed",
  "delivery_id",
  "file_name",
  "sha256",
  "bytes",
  "transactions",
];
type Expected = Pick<
  CarrierDelivery,
  "feed" | "deliveryId" | "name" | "sha256" | "bytes" | "expectedCount"
>;
const key = (r: Expected) => r.feed + "/" + r.deliveryId;
export const al3File = (name: string) => /\.(al3|dat|[0-9]{3})$/i.test(name);

export function deliveryList(text: string): Expected[] {
  const rows = readCsvRows(text);
  const header = rows.shift();
  if (
    !header ||
    header.length !== deliveryHeaders.length ||
    header.some((h, i) => h !== deliveryHeaders[i]) ||
    !rows.length ||
    rows.length > 100
  )
    throw new Error("Use the delivery template with 1–100 rows.");
  const seen = new Set<string>();
  return rows.map((fields, i) => {
    const [feed, deliveryId, name, hash, size, count] = fields;
    if (
      fields.length !== deliveryHeaders.length ||
      !/^[a-z][a-z0-9-]{0,47}$/.test(feed) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(deliveryId) ||
      !name ||
      !/^[a-f0-9]{64}$/i.test(hash) ||
      !/^[1-9][0-9]{0,7}$/.test(size) ||
      (count && (!al3File(name) || !/^[1-9][0-9]{0,6}$/.test(count)))
    )
      throw new Error(
        `Row ${i + 2} needs a valid feed, delivery ID, filename, SHA-256 and size. Supply a transaction count only for AL3, DAT or numbered files.`,
      );
    const item = {
      feed,
      deliveryId,
      name,
      sha256: hash.toLowerCase(),
      bytes: Number(size),
      expectedCount: count ? Number(count) : null,
    };
    if (seen.has(key(item)))
      throw new Error(`Repeated feed and delivery ID on row ${i + 2}.`);
    seen.add(key(item));
    return item;
  });
}

export function compareDeliveries(
  expected: Expected[],
  actual: CarrierDelivery[],
) {
  const saved = new Map(actual.map((r) => [key(r), r]));
  return expected.map((input, i) => {
    const row = saved.get(key(input));
    const issues: string[] = [];
    if (!row) issues.push("Missing");
    else {
      if (!row.receivedAt) issues.push("Unconfirmed");
      if (row.conflictAt) issues.push("Conflicting resend");
      if (row.name !== input.name) issues.push("Filename differs");
      if (row.sha256 !== input.sha256) issues.push("Checksum differs");
      if (row.bytes !== input.bytes) issues.push("Size differs");
      if (al3File(input.name)) {
        if (input.expectedCount === null) issues.push("Expected count missing");
        if (row.observedCount === null) issues.push("Unable to count");
        else if (
          input.expectedCount !== null &&
          row.observedCount !== input.expectedCount
        )
          issues.push("Count differs");
        if (
          row.expectedCount !== null &&
          row.expectedCount !== row.observedCount
        )
          issues.push("Sender count not confirmed");
      }
    }
    return {
      line: i + 2,
      feed: input.feed,
      deliveryId: input.deliveryId,
      issues,
      receivedAt: row?.receivedAt,
      actual: row?.observedCount,
      expected: input.expectedCount,
    };
  });
}

/** Why a key is refusing files, in words a manager can act on. */
export function pauseLabel(
  paused: "issuer" | "expired" | null | undefined,
  issuer: string,
  expiresAt: string,
  date: (value: string) => string,
) {
  return paused === "issuer"
    ? `Paused · ${issuer} issued this key and is no longer an active manager`
    : paused === "expired"
      ? `Paused · this key expired ${date(expiresAt)}`
      : "";
}
