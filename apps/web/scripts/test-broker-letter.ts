import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  AmsAccountSchema,
  AmsPolicySchema,
  AmsRenewalSchema,
  AmsRenewalSheetSchema,
  type AmsRecord,
} from "@openams/contracts";
import {
  brokerPolicies,
  brokerFollowUp,
  canPrepare,
  letterFields,
  letterFilename,
  letterProblem,
  letterView,
  outsideTerm,
  setLetterStatus,
} from "../src/features/agency/broker-letter-model";
import { brokerPdf } from "../src/features/agency/broker-letter-pdf";
import { dashboardRows } from "../src/features/agency/renewal-dashboard-model";
import { compareEdits } from "../src/features/agency/renewal-steps";

const day = "2027-01-04";
const date = "2027-03-01";
const account = {
  id: "sample",
  data: AmsAccountSchema.parse({
    name: "Example Studio",
    legalName: "Example Studio LLC",
    consolidatedAccountIds: ["old"],
    notes: "Private prospect note",
  }),
} as AmsRecord<"accounts">;
const prior = {
  id: "old",
  archivedAt: day,
  data: {
    legalName: "Earlier Fixture Ltd",
    consolidation: { targetId: account.id },
  },
} as AmsRecord<"accounts">;
const policy = {
  id: "draft",
  data: AmsPolicySchema.parse({
    accountId: account.id,
    carrier: "Fixture Mutual",
    number: "TEST/100",
    line: "Property",
    effectiveDate: "2026-03-01",
    expirationDate: date,
    premiumCents: 600000,
    notes: "Internal premium notes",
  }),
} as AmsRecord<"policies">;
const second = {
  ...policy,
  id: "active",
  data: {
    ...policy.data,
    number: "TEST-201",
    accountId: "old",
    status: "active" as const,
  },
};
const book = {
  accounts: [account],
  archivedAccounts: [prior],
  policies: [policy, second],
};
const [row] = dashboardRows(book, day);
assert.deepEqual(
  brokerPolicies({
    ...row,
    policies: [
      ...row.policies,
      { ...policy, archivedAt: day },
      { ...policy, data: { ...policy.data, accountId: "other" } },
      { ...policy, data: { ...policy.data, expirationDate: day } },
    ],
  })
    .map((p) => p.id)
    .sort(),
  ["active", "draft"],
);
assert.ok(canPrepare(policy, day));
assert.ok(canPrepare(second, day));
assert.equal(canPrepare(second, date), false);
assert.equal(
  canPrepare(
    { ...second, data: { ...second.data, cancellationDate: day } },
    day,
  ),
  false,
);
assert.equal(
  canPrepare(
    { ...second, data: { ...second.data, status: "nonrenewed" } },
    day,
  ),
  false,
);

const fields = letterFields(book, policy, "Example Brokerage", day);
assert.equal(fields.insured, "Example Studio LLC");
assert.equal(
  letterFields(book, second, "Example Brokerage", day).insured,
  "Earlier Fixture Ltd",
);
assert.equal(fields.effective, "");
assert.ok(letterProblem(fields));
fields.effective = date;
assert.ok(outsideTerm(policy, "2026-02-28"));
assert.ok(outsideTerm(policy, "2027-03-02"));
for (const valid of ["", policy.data.effectiveDate, day, date])
  assert.equal(outsideTerm(policy, valid), false);
assert.ok(letterProblem({ ...fields, effective: "2027-02-29" }));
assert.ok(letterProblem({ ...fields, agency: "   " }));
assert.equal(letterProblem(fields), "");
const letter = letterView(policy, fields);
assert.ok(
  letter.rows.some(
    ([key, value]) => key === "Policy number" && value === "TEST/100",
  ),
);
assert.ok(
  letter.rows.some(
    ([key, value]) => key === "Carrier" && value === "Fixture Mutual",
  ),
);
assert.ok(
  !/Private prospect|Internal premium|600000/.test(JSON.stringify(letter)),
);
assert.equal(letterFilename(policy, day), "BOR-TEST-100-2027-01-04.pdf");
const file = await brokerPdf(letter);
assert.equal(file.type, "application/pdf");
assert.equal(
  (await PDFDocument.load(await file.arrayBuffer())).getPageCount(),
  1,
);
await assert.rejects(
  brokerPdf({ ...letter, request: "one line\n".repeat(48) }),
  /one page/,
);
await assert.rejects(
  brokerPdf({ ...letter, signer: "x".repeat(160) }),
  /too long/,
);
const font = () =>
  readFile(new URL("../public/fonts/noto-sans-regular.ttf", import.meta.url));
const multilingual = await brokerPdf(
  letterView(policy, {
    ...fields,
    insured: "Łukasz Studio · Ọ̀la",
    signer: "Nguyễn".normalize("NFD"),
    agency: "Αθήνα",
    request: "Підтвердіть.",
  }),
  font,
);
const bytes = Buffer.from(await multilingual.arrayBuffer());
const doc = await PDFDocument.load(bytes);
assert.equal(doc.getPageCount(), 1);
// Text extraction still works when subsetting has removed visible glyphs.
// Require the original font program on every platform, including minimal CI.
const originalFont = await font();
assert.ok(
  doc.context
    .enumerateIndirectObjects()
    .some(
      ([, obj]) =>
        obj instanceof PDFRawStream &&
        originalFont.equals(decodePDFRawStream(obj).decode()),
    ),
  "embed the complete Unicode font",
);
// When Poppler is installed, verify ink across the insured's name on the
// rendered page, excluding the label and horizontal rules on either side.
const page = spawnSync("pdftoppm", ["-singlefile", "-gray", "-r", "72", "-"], {
  input: bytes,
});
if (page.error && "code" in page.error && page.error.code === "ENOENT") {
  console.log(
    "PDF raster check skipped. Install pdftoppm to render the letter.",
  );
} else {
  assert.ifError(page.error);
  assert.equal(page.status, 0);
  const header = "P5\n612 792\n255\n";
  assert.equal(page.stdout.subarray(0, header.length).toString(), header);
  const pixels = page.stdout.subarray(header.length);
  const ink = new Set<number>();
  for (let y = 178; y < 192; y++)
    for (let x = 210; x < 300; x++) if (pixels[y * 612 + x] < 180) ink.add(x);
  assert.ok(ink.size > 40, "the printed insured name must be legible");
}
await assert.rejects(brokerPdf({ ...letter, signer: "例" }, font), /PDF font/);

const base = AmsRenewalSheetSchema.parse({
  accountId: account.id,
  expirationDate: date,
  brokerStatus: "signed",
});
const sent = {
  ...base,
  brokerLetters: setLetterStatus(base, policy.id, "sent"),
};
const both = setLetterStatus(sent, second.id, "submitted");
const grouped = dashboardRows(
  {
    ...book,
    renewalsheets: [
      { id: "primary-sheet", data: { ...base, brokerLetters: both } },
      {
        id: "other-sheet",
        data: { ...base, accountId: second.data.accountId },
      },
    ] as AmsRecord<"renewalsheets">[],
  },
  day,
)[0];
assert.deepEqual(brokerPolicies(grouped, account.id), [policy]);
assert.deepEqual(brokerPolicies(grouped, second.data.accountId), [second]);
// Consolidation retains a live source account. Neither iteration order nor a
// case linking both policies may split the row or hide its original plans.
const retained = {
  ...prior,
  archivedAt: null,
  data: { ...prior.data, consolidatedAccountIds: [] },
};
const renewal = {
  id: "combined",
  data: AmsRenewalSchema.parse({
    accountId: account.id,
    title: "Fixture renewal",
    policyIds: [policy.id, second.id],
    expirationDate: date,
  }),
} as AmsRecord<"renewals">;
for (const accounts of [
  [account, retained],
  [retained, account],
]) {
  for (const renewals of [[], [renewal]]) {
    const rows = dashboardRows(
      {
        accounts,
        policies: book.policies,
        renewals,
        renewalsheets: grouped.sheets,
      },
      day,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].account.id, account.id);
    assert.equal(rows[0].sheets.length, 2);
    assert.equal(rows[0].cases.length, renewals.length);
    assert.deepEqual(brokerPolicies(rows[0], account.id), [policy]);
    assert.deepEqual(brokerPolicies(rows[0], retained.id), [second]);
  }
}
assert.deepEqual(brokerPolicies(row, account.id), [policy, second]);
assert.deepEqual(both, [
  { policyId: policy.id, status: "sent" },
  { policyId: second.id, status: "submitted" },
]);
assert.deepEqual(
  setLetterStatus({ ...base, brokerLetters: both }, policy.id, "unknown"),
  [both[1]],
);
assert.equal(sent.brokerStatus, "signed");
const competing = {
  ...base,
  brokerLetters: setLetterStatus(base, policy.id, "effective"),
};
assert.deepEqual(compareEdits(base, sent, competing).conflicts, [
  "brokerLetters",
]);
const two = { ...base, brokerLetters: both };
const mine = {
  ...base,
  brokerLetters: setLetterStatus(two, policy.id, "signed"),
};
const theirs = {
  ...base,
  brokerLetters: setLetterStatus(two, second.id, "effective"),
};
const independent = compareEdits(two, mine, theirs);
assert.deepEqual(independent.conflicts, []);
assert.deepEqual(independent.result.brokerLetters, [
  { policyId: policy.id, status: "signed" },
  { policyId: second.id, status: "effective" },
]);
assert.deepEqual(independent.result, independent.useSaved);
const clear = {
  ...base,
  brokerLetters: setLetterStatus(two, policy.id, "unknown"),
};
assert.deepEqual(compareEdits(two, clear, theirs).result.brokerLetters, [
  { policyId: second.id, status: "effective" },
]);
const overlap = compareEdits(two, { ...base, brokerLetters: [] }, mine);
assert.deepEqual(overlap.letters.conflicts, [policy.id]);
assert.deepEqual(overlap.result.brokerLetters, []);
assert.deepEqual(overlap.useSaved.brokerLetters, [
  { policyId: policy.id, status: "signed" },
]);
assert.deepEqual(compareEdits(two, mine, clear).letters.conflicts, [policy.id]);
assert.deepEqual(compareEdits(two, mine, mine).conflicts, []);
assert.deepEqual(
  compareEdits(base, sent, { ...base, broker: "Earlier agency" }).result,
  { ...sent, broker: "Earlier agency" },
);

const task = (step: number, policyId = policy.id, status = "open") =>
  ({
    id: "t" + step,
    data: { policyId, status, workflow: { title: "Broker of record", step } },
  }) as AmsRecord<"tasks">;
const tasks = [
  task(4),
  task(1, second.id),
  task(1, policy.id, "done"),
  { ...task(1), archivedAt: day },
  task(2),
];
assert.equal(brokerFollowUp({ tasks }, policy.id)?.id, "t2");
assert.equal(brokerFollowUp({ tasks }, second.id)?.id, "t1");
assert.equal(brokerFollowUp({ tasks }, "other"), undefined);
console.log(
  "Broker letter review, one-page PDF, independent policy statuses and task order passed.",
);
