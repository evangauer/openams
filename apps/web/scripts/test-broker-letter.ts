import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  AmsAccountSchema,
  AmsPolicySchema,
  AmsRenewalSchema,
  AmsRenewalSheetSchema,
  type AmsRecord,
} from "@openams/contracts";
import {
  workflowSteps,
  workflowTemplates,
} from "../src/features/agency/account-workflows";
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
const insured = "Thị Bích · Saṅkhyā · Łukasz Studio";
const agency = "Αθήνα · ǹ ḿ ṃ ṅ ṣ ẹ ị ọ ụ";
const multilingual = await brokerPdf(
  letterView(policy, {
    ...fields,
    insured,
    signer: "Ọ̀la Nguyễn".normalize("NFD"),
    agency,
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
const streams = doc.context
  .enumerateIndirectObjects()
  .flatMap(([, obj]) =>
    obj instanceof PDFRawStream
      ? [Buffer.from(decodePDFRawStream(obj).decode())]
      : [],
  );
assert.ok(
  streams.some((stream) => originalFont.equals(stream)),
  "embed the complete Unicode font",
);
// Render only the insured's name at four pixels per point. The higher
// resolution distinguishes the dot below the i in Thị from the gap before it.
const crop = ["-x", "840", "-y", "708", "-W", "720", "-H", "60"];
const page = spawnSync(
  "pdftoppm",
  ["-singlefile", "-gray", "-r", "288", ...crop, "-"],
  { input: bytes },
);
if (page.error && "code" in page.error && page.error.code === "ENOENT") {
  console.log(
    "PDF raster check skipped. Install pdftoppm to render the letter.",
  );
} else {
  assert.ifError(page.error);
  assert.equal(page.status, 0);
  const header = "P5\n720 60\n255\n";
  assert.equal(page.stdout.subarray(0, header.length).toString(), header);
  const pixels = page.stdout.subarray(header.length);
  const ink = new Set<number>();
  for (let y = 0; y < 60; y++)
    for (let x = 0; x < 720; x++) if (pixels[y * 720 + x] < 180) ink.add(x);
  assert.ok(ink.size > 320, "the printed insured name must be legible");
  assert.ok(
    [...ink].some(
      (x) =>
        x >= 50 &&
        x < 66 &&
        pixels[36 * 720 + x] < 180 &&
        pixels[53 * 720 + x] < 180,
    ),
    "the dot in Thị should align with the stem of the i",
  );
}
// The full font uses glyph IDs directly. Check that the PDF keeps the
// original glyphs even on CI machines without Poppler.
const embedded = fontkit.create(originalFont);
for (const value of [insured, agency]) {
  const ids = [...value].map((c) =>
    embedded
      .glyphForCodePoint(c.codePointAt(0)!)
      .id.toString(16)
      .padStart(4, "0"),
  );
  assert.ok(
    streams.some((stream) =>
      stream.includes(`<${ids.join("").toUpperCase()}>`),
    ),
    `preserve the spelling of ${value}`,
  );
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

// The follow-ups are spread over working days from a Friday, never past the policy's end.
const due = (ends?: string) =>
  workflowSteps("broker", "2027-01-08", ends).map((step) => step.dueDate);
assert.deepEqual(due(), ["2027-01-08", "2027-01-12", "2027-01-13", "2027-01-22"]);
assert.deepEqual(due("2027-03-01"), due());
assert.deepEqual(due("2027-01-13"), ["2027-01-08", "2027-01-12", "2027-01-13", "2027-01-13"]);
assert.deepEqual(due("2027-01-01"), due());
// A term that ends on a Sunday gets the Friday before, but never a day already gone.
assert.deepEqual(due("2027-01-17"), ["2027-01-08", "2027-01-12", "2027-01-13", "2027-01-15"]);
assert.deepEqual(
  new Set(workflowSteps("broker", "2027-01-09", "2027-01-10").map((step) => step.dueDate)),
  new Set(["2027-01-09"]),
);
for (const name of Object.keys(workflowTemplates) as (keyof typeof workflowTemplates)[]) {
  const steps = workflowSteps(name, day);
  assert.equal(steps[0].dueDate, day);
  assert.ok(new Set(steps.map((step) => step.dueDate)).size > 1, name);
  assert.deepEqual(steps.map((step) => step.dueDate), steps.map((step) => step.dueDate).sort());
}
console.log(
  "Broker letter review, one-page PDF, independent policy statuses, task order and dates passed.",
);
