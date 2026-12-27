import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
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
await assert.rejects(brokerPdf({ ...letter, signer: "例" }), /PDF font/);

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
