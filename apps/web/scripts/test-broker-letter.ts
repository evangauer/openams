import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument, PDFDict, PDFName } from "pdf-lib";
import {
  AmsAccountSchema,
  AmsPolicySchema,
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
    insured: "Łukasz Studio",
    signer: "Nguyễn".normalize("NFD"),
    agency: "Αθήνα",
    request: "Підтвердіть.",
  }),
  font,
);
const doc = await PDFDocument.load(await multilingual.arrayBuffer());
assert.equal(doc.getPageCount(), 1);
assert.ok(
  doc.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict).keys()
    .length > 3,
);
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
