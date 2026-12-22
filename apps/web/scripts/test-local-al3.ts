import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  compareOnDevice,
  expectedHeader,
  termHeader,
  localTerms,
} from "../src/features/agency/local-al3";
import type { AmsRecord } from "@openams/contracts";

const tx = (number: string) =>
  "2TRG212   ".padEnd(212) +
  ("5BPI285   F100015BISB10001    " + number).padEnd(285);
const message = (...numbers: string[]) =>
  "1MHG176   ".padEnd(176) + numbers.map(tx).join("") + "3MTG060   ".padEnd(60);
const bytes =
  message("TEST-001", "TEST-001") + "\r\n" + message("TEST-002", "MISSING");
const delivery = new File([bytes], "fictional.001");
const csv = (text: string) => new File([text], "fictional.csv");
const terms = [
  termHeader,
  "T1,A1,TEST-001,GL,C1,2025-01-01,2026-01-01,expired,",
  "T2,A1,TEST-001,GL,C1,2026-01-01,2027-01-01,active,T1",
  "T3,A2,TEST-002,GL,C2,2026-01-01,2027-01-01,draft,",
].join("\n");
const expected = [
  expectedHeader,
  "1,1,TEST-001,renewal,2027-01-01,T2",
  "1,2,TEST-001,endorsement,2026-01-01,T2",
  "2,1,TEST-002,cancellation,2026-06-30,REVIEW",
  "2,2,MISSING,cancellation,2026-07-31,REVIEW",
].join("\n");
const run = (source = terms, reference = expected, digest = "") =>
  compareOnDevice(
    delivery,
    { terms: csv(source), expected: csv(reference) },
    digest,
  );

// Browser comparison has no HTTP dependency, including every error path.
const realFetch = globalThis.fetch;
let requests = 0;
globalThis.fetch = async () => {
  requests++;
  throw Error("Unexpected network request");
};
try {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const result = await run("\uFEFF" + terms, expected, digest.toUpperCase());
  assert.deepEqual(
    result.outcomes?.map((row) => [row.actual, row.agrees]),
    [
      ["T2", true],
      ["T2", true],
      ["REVIEW", true],
      ["REVIEW", true],
    ],
  );
  assert.equal(result.rows[0].candidate?.carrier, "C1");
  assert.equal(result.rows[2].candidate, null);
  assert.equal(result.rows[3].issue, "No matching policy number");

  // Same number, wrong year. The actual term must be reported, even if the
  // expected term also exists. Both kinds of unexpected result require review.
  const mismatch = await run(
    terms,
    expected.replace(",T2", ",T1").replace(",REVIEW", ",T3"),
  );
  assert.deepEqual(
    mismatch.outcomes?.map((row) => row.agrees),
    [false, true, false, true],
  );
  assert.equal(mismatch.outcomes?.[0].actual, "T2");
  const linked = await run(
    terms + "\nT4,A1,TEST-999,GL,C1,2027-01-01,2028-01-01,draft,T2",
  );
  assert.match(linked.rows[0].issue!, /linked renewal/);
  assert.equal(linked.outcomes?.[0].agrees, false);

  const snapshot = [...localTerms(terms).values()].map((term) => ({
    ...term,
    kind: "policies",
  })) as AmsRecord<"policies">[];
  const before = structuredClone(snapshot);
  const manual = await compareOnDevice(delivery, { policies: snapshot });
  assert.equal(manual.rows[0].issue, "Multiple policy terms");
  assert.deepEqual(
    manual.compare(result.outcomes!.map((o) => o.check)).rows,
    result.rows,
  );
  assert.deepEqual(snapshot, before);
  const csvOnly = await compareOnDevice(delivery, { terms: csv(terms) });
  assert.deepEqual(csvOnly.rows, manual.rows);
  for (const invalid of [
    expected.replace("1,2,", "2,1,"),
    expected.replace("2027-01-01", "2027-02-29"),
    expected.replace("TEST-001", "OTHER"),
    expected.replace(",T2", ",T3"),
    expected.replace("renewal", "unknown"),
    expected.split("\n").slice(0, -1).join("\n"),
    expected.replace("transaction_type", "action"),
    "",
  ])
    await assert.rejects(run(terms, invalid));
  for (const invalid of [
    terms.replace("T2,A", "T1,A"),
    terms.replace("active,T1", "active,UNKNOWN"),
    terms.replace("active,T1", "active,T3"),
    terms.replace("active,T1", "active,T2"),
    terms.replace("GL,C1", "GL,C1,unexpected"),
    terms.replace("2025-01-01", "2026-01-01"),
    terms.replace("expired", "pending"),
    terms.replace("term_ref", "id"),
    terms.replace("T3,A2", "REVIEW,A2"),
    "a".repeat(200001),
  ])
    await assert.rejects(run(invalid));
  await assert.rejects(run(terms, expected, "0".repeat(64)), /differs/);
  await assert.rejects(run(terms, expected, "invalid"), /SHA-256/);
  await assert.rejects(
    compareOnDevice(delivery, {
      terms: new File([new Uint8Array([255])], "bad.csv"),
    }),
    /UTF-8/,
  );
  for (const file of [
    new File([bytes], "bad.xml"),
    new File([], "empty.al3"),
    new File(["not a download"], "words.al3"),
  ])
    await assert.rejects(compareOnDevice(file, { policies: [] }));
  // A file that is cut short or damaged is read as far as it can be, and says where
  // it could not. It can't pass a check against an independent list.
  for (const [file, position] of [
    [new File([bytes.slice(0, -1)], "short.dat"), "2/2"],
    [new File([bytes.replace("TEST-001", "TEST-ö01")], "nonascii.001"), "1/1"],
  ] as const) {
    const { rows } = await compareOnDevice(file, { policies: snapshot });
    assert.deepEqual(
      rows.filter((row) => row.lost).map((row) => row.message + "/" + row.transaction),
      [position],
    );
    await assert.rejects(
      compareOnDevice(file, { terms: csv(terms), expected: csv(expected) }),
      /can't be read/,
    );
  }
  assert.equal(requests, 0);
  console.log(
    "Local AL3 checks passed for in-memory policies, CSV expectations, term identity, digests, malformed files and no fetch.",
  );
} finally {
  globalThis.fetch = realFetch;
}
