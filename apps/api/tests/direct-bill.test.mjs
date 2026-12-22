import assert from "node:assert/strict";
import { test } from "node:test";
import { commissionRemaining, STATEMENT_ROWS, STATEMENT_SET } from "@openams/contracts";
import { backend } from "./support/backend.mjs";
import { agencyBooks, code } from "./support/books.mjs";

test(`${backend}: a producer who left keeps what they sold and blocks nothing`, async (t) => {
  const b = await agencyBooks(t, "direct-departed");
  const client = await b.account("Fictional Orchard");
  const lee = await b.policy(client, "L-1", "direct", 6_000, 10, { producerId: "lee" });
  const pat = await b.policy(client, "L-2", "direct", 6_000, 10);
  const share = await b.run(
    "accountant",
    "commissions",
    "commission.allocate",
    { producerId: "lee", producerShareBps: 4_000 },
    lee.commission,
  );
  let statement = await b.statement("LEFT", [
    { policyNumber: "L-1", premiumCents: 600_000, commissionCents: 60_000 },
    { policyNumber: "L-2", premiumCents: 600_000, commissionCents: 60_000 },
  ]);
  statement = await b.match(statement, "row-1", share.records[0]);
  statement = await b.match(statement, "row-2", pat.commission);
  b.members.find((m) => m.id === "lee").active = false;

  const posted = await b.post(statement);
  assert.equal(posted.records.find((r) => r.kind === "statements").data.status, "posted");
  const received = await b.get(lee.commission);
  assert.deepEqual(
    [received.data.producerId, received.data.producerShareBps, received.data.receivedCents],
    ["lee", 4_000, 60_000],
  );
  await b.run(
    "accountant",
    "commissions",
    "commission.adjust",
    { date: b.today, premiumDeltaCents: 0, commissionDeltaCents: -100, sourceReference: "Fictional note" },
    received,
  );
  // Their policies are still serviced.
  const endorsed = await b.run(
    "manager",
    "policies",
    "policy.endorse",
    { effectiveDate: b.today, premiumDeltaCents: 10_000, sourceReference: "Fictional endorsement" },
    lee.policy,
  );
  assert.equal(endorsed.records.find((r) => r.kind === "commissions").data.producerId, "lee");
  // Nobody can be given new work under their name.
  await assert.rejects(
    b.run("accountant", "commissions", "commission.allocate", { producerId: "lee", producerShareBps: 100 }, pat.commission),
    code("stale_record"),
  );
  await assert.rejects(
    b.run(
      "accountant",
      "commissions",
      "commission.allocate",
      { producerId: "lee", producerShareBps: 100 },
      await b.get(pat.commission),
    ),
    code("invalid_owner"),
  );
  await assert.rejects(b.policy(client, "L-3", "direct", 100, 10, { producerId: "lee" }), code("invalid_owner"));
  // The next term goes to whoever has the account now.
  const account = await b.get(client);
  await b.run("manager", "accounts", "update", { producerId: "pat" }, account);
  b.today = "2027-11-01";
  const renewed = await b.run(
    "manager",
    "policies",
    "policy.renew",
    { number: "L-1", effectiveDate: "2027-11-01", expirationDate: "2028-11-01" },
    await b.get(lee.policy),
  );
  assert.equal(renewed.records[0].data.producerId, "pat");
});

test(`${backend}: a carrier that pays more, less or in parts still closes`, async (t) => {
  const b = await agencyBooks(t, "direct-differences");
  const client = await b.account("Fictional Mill Works");
  const high = await b.policy(client, "O-1", "direct", 6_000, 10);
  let statement = await b.statement("HIGH", [
    { policyNumber: "O-1", premiumCents: 600_000, commissionCents: 66_000 },
  ]);
  await assert.rejects(b.match(statement, "row-1", high.commission), code("commission_mismatch"));
  statement = await b.match(statement, "row-1", high.commission, { accepted: true });
  await b.post(statement);
  let paid = await b.get(high.commission);
  assert.deepEqual([paid.data.status, paid.data.differenceCents], ["reconciled", 6_000]);
  assert.match(paid.data.differenceReason, /HIGH/);

  // Paid monthly as the premium comes in: the same rate on part of the premium.
  const monthly = await b.policy(client, "I-1", "direct", 6_000, 10);
  const part = { policyNumber: "I-1", premiumCents: 50_000, commissionCents: 5_000 };
  statement = await b.statement("PARTS", [part, { ...part, transactionDate: "2026-11-02" }]);
  statement = await b.match(statement, "row-1", monthly.commission);
  statement = await b.match(statement, "row-2", monthly.commission);
  await b.post(statement);
  const partly = await b.get(monthly.commission);
  assert.deepEqual([partly.data.status, partly.data.receivedCents], ["partial", 10_000]);
  // Any other premium has to be looked at.
  statement = await b.statement("ODD", [{ ...part, commissionCents: 4_000 }]);
  await assert.rejects(b.match(statement, "row-1", partly), code("statement_match_mismatch"));
  statement = await b.match(statement, "row-1", partly, { reviewedMissingFields: true });
  await b.post(statement);

  // Two rows can't take more than is left between them.
  statement = await b.statement("OVER", [
    { policyNumber: "I-1", premiumCents: null, commissionCents: 40_000 },
    { policyNumber: "I-1", premiumCents: null, commissionCents: 40_000 },
  ]);
  const review = { reviewedMissingFields: true };
  statement = await b.match(statement, "row-1", monthly.commission, review);
  await assert.rejects(
    b.match(statement, "row-2", monthly.commission, review),
    code("commission_mismatch"),
  );
  statement = await b.match(statement, "row-2", monthly.commission, { ...review, accepted: true });
  await b.post(statement);
  const over = await b.get(monthly.commission);
  assert.deepEqual(
    [over.data.receivedCents, over.data.differenceCents, over.data.status],
    [94_000, 34_000, "reconciled"],
  );

  // A difference left open earlier closes with a reason, and opens again.
  const low = await b.policy(client, "S-1", "direct", 1_000, 10);
  await b.run(
    "accountant",
    "commissions",
    "commission.receive",
    { amountCents: 9_000, date: b.today, statementReference: "Fictional check" },
    low.commission,
  );
  const partial = await b.get(low.commission);
  assert.equal(commissionRemaining(partial.data), 1_000);
  const closed = (
    await b.run("accountant", "commissions", "commission.settle", {}, partial, { reason: "Paid at 9%" })
  ).records[0];
  assert.deepEqual([closed.data.status, closed.data.differenceReason], ["reconciled", "Paid at 9%"]);
  await assert.rejects(b.run("accountant", "commissions", "commission.settle", {}, closed), code("no_changes"));
  const reopened = (
    await b.run("accountant", "commissions", "commission.settle", { accepted: false }, closed)
  ).records[0];
  assert.deepEqual([reopened.data.status, commissionRemaining(reopened.data)], ["partial", 1_000]);
  await assert.rejects(
    b.run("accountant", "commissions", "commission.settle", {}, reopened, { reason: "" }),
    code("reason_required"),
  );
  await assert.rejects(
    b.run("accountant", "commissions", "update", { differenceCents: 5 }, low.commission),
    code("stale_record"),
  );
});

test(`${backend}: a cancellation expects commission back, and a reinstatement puts it right`, async (t) => {
  const b = await agencyBooks(t, "direct-cancellation");
  const client = await b.account("Fictional Harbor Bakery");
  const { policy, commission } = await b.policy(client, "C-1", "direct", 6_000, 10);
  await assert.rejects(
    b.run(
      "manager",
      "policies",
      "policy.cancel",
      { effectiveDate: b.today, sourceReference: "Notice", returnPremiumCents: 600_001 },
      policy,
    ),
    code("return_exceeds_premium"),
  );
  const cancelled = await b.run(
    "manager",
    "policies",
    "policy.cancel",
    { effectiveDate: b.today, sourceReference: "Notice", returnPremiumCents: 300_000 },
    policy,
  );
  const back = cancelled.records.find((r) => r.kind === "commissions");
  assert.deepEqual(
    [back.data.transaction, back.data.premiumCents, back.data.expectedCents],
    ["cancellation", -300_000, -30_000],
  );
  let statement = await b.statement("BACK", [
    { policyNumber: "C-1", premiumCents: 600_000, commissionCents: 60_000 },
    {
      policyNumber: "C-1",
      transaction: "cancellation",
      transactionDate: b.today,
      premiumCents: -300_000,
      commissionCents: -30_000,
    },
  ]);
  // Both rows agree with what is expected, so they are matched together.
  statement = (
    await b.run(
      "accountant",
      "statements",
      "statement.match",
      {
        matches: [
          { rowId: "row-1", commissionId: commission.id },
          { rowId: "row-2", commissionId: back.id },
        ],
      },
      statement,
    )
  ).records[0];
  await b.post(statement);
  assert.deepEqual(await b.bank("operating_cash"), ["2026-11-02 300"]);
  const reinstated = await b.run(
    "manager",
    "policies",
    "policy.reinstate",
    { effectiveDate: b.today, sourceReference: "Reinstatement notice" },
    await b.get(policy),
  );
  const term = reinstated.records.find((r) => r.kind === "policies").data;
  assert.equal(term.returnPremiumCents, undefined);
  assert.equal(term.reinstatements[0].returnPremiumCents, 300_000);
  assert.equal(reinstated.records.find((r) => r.kind === "commissions").data.expectedCents, 30_000);
  // Without an amount, nothing is made up.
  const plain = await b.policy(client, "C-2", "direct", 6_000, 10);
  const quiet = await b.run(
    "manager",
    "policies",
    "policy.cancel",
    { effectiveDate: b.today, sourceReference: "Notice" },
    plain.policy,
  );
  assert.ok(!quiet.records.some((r) => r.kind === "commissions"));
  assert.ok(!("returnPremiumCents" in quiet.records[0].data));
  // The carrier's figure comes later, and is corrected after that.
  const give = async (cents, record) =>
    b.run("manager", "policies", "policy.returnPremium", { returnPremiumCents: cents }, record ?? (await b.get(plain.policy)));
  await assert.rejects(give(100, await b.get(policy)), code("invalid_policy_state"));
  await assert.rejects(give(600_001), code("return_exceeds_premium"));
  const later = await give(200_000);
  assert.equal(later.records[0].data.returnPremiumCents, 200_000);
  assert.equal(later.records[1].data.expectedCents, -20_000);
  assert.equal((await give(150_000)).records[1].data.expectedCents, 5_000);
  await assert.rejects(give(150_000), code("no_changes"));
});

test(`${backend}: statement rows nobody expected are added, recorded without a policy, or taken back`, async (t) => {
  const b = await agencyBooks(t, "direct-unexpected");
  const client = await b.account("Fictional Studio");
  const { policy, commission } = await b.policy(client, "U-1", "direct", 1_000, 10);
  let statement = await b.statement("MIXED", [
    { policyNumber: "U-1", premiumCents: 100_000, commissionCents: 10_000 },
    { policyNumber: "U-1", transaction: "adjustment", transactionDate: b.today, premiumCents: null, commissionCents: 2_500 },
    { policyNumber: "OLD-9", premiumCents: 50_000, commissionCents: 5_000 },
  ]);
  statement = await b.match(statement, "row-1", commission);
  const run = (data, extra) =>
    b
      .run("accountant", "statements", "statement.match", data, statement, extra)
      .then((r) => (statement = r.records.find((x) => x.kind === "statements")));
  await assert.rejects(run({ rowId: "row-2", addToPolicyId: policy.id }, { reason: "" }), code("reason_required"));
  await run({ rowId: "row-2", addToPolicyId: policy.id }, { reason: "Fictional bonus" });
  await assert.rejects(run({ rowId: "row-3", withoutPolicy: true }, { reason: "" }), code("reason_required"));
  await assert.rejects(
    run({ rowId: "row-3", withoutPolicy: true, commissionId: commission.id }),
    code("invalid_request"),
  );
  await run({ rowId: "row-3", withoutPolicy: true });
  const posted = await b.post(statement);
  assert.equal(posted.records.find((r) => r.kind === "statements").data.status, "posted");
  // The deposit is the whole statement.
  assert.deepEqual(await b.bank("operating_cash"), ["2026-11-02 175"]);
  const added = (await b.list("commissions")).find((c) => c.data.transaction === "adjustment");
  assert.deepEqual([added.data.receivedCents, added.data.status, added.data.producerId], [2_500, "reconciled", "pat"]);

  // Two receipts were entered in error. Their rows open again; the third stays.
  const journals = posted.records.filter((r) => r.kind === "journals");
  for (const row of ["row-1", "row-3"])
    await b.run(
      "accountant",
      "journals",
      "journal.reverseCommission",
      { date: b.today, sourceReference: "Fictional correction" },
      journals.find((j) => j.data.rowId === row),
    );
  statement = await b.get(statement);
  assert.deepEqual(
    statement.data.rows.map((row) => row.status),
    ["unmatched", "posted", "unmatched"],
  );
  assert.equal(statement.data.status, "partial");
  assert.equal((await b.get(commission)).data.status, "expected");
  statement = await b.match(statement, "row-1", commission);
  await b.post(statement);
  assert.equal((await b.ledger()).commission_income, -125_00);
  await assert.rejects(
    b.run(
      "accountant",
      "journals",
      "journal.reverseCommission",
      { date: b.today, sourceReference: "Again" },
      journals.find((j) => j.data.rowId === "row-1"),
    ),
    code("duplicate_record"),
  );
  // Commission on an agency-billed policy only comes from its invoices.
  const agency = await b.policy(client, "U-2", "agency", 1_000, 10);
  await assert.rejects(
    b.run("accountant", "commissions", "create", {
      accountId: client.id,
      policyId: agency.policy.id,
      carrier: "Fictional Mutual",
      transaction: "cancellation",
      transactionDate: b.today,
      premiumCents: -100,
      expectedCents: -10,
    }),
    code("direct_bill_required"),
  );
});

test(`${backend}: a long statement is matched and posted in sets`, async (t) => {
  const b = await agencyBooks(t, "direct-long");
  const client = await b.account("Fictional Fleet");
  const count = STATEMENT_SET + 10;
  const terms = [];
  for (let n = 0; n < count; n++)
    terms.push(await b.policy(client, `N-${n}`, "direct", 1_000, 10));
  let statement = await b.statement(
    "LONG",
    terms.map((_, n) => ({ policyNumber: `N-${n}`, premiumCents: 100_000, commissionCents: 10_000 })),
  );
  const matches = terms.map(({ commission }, n) => ({ rowId: `row-${n + 1}`, commissionId: commission.id }));
  await assert.rejects(
    b.run("accountant", "statements", "statement.match", { matches }, statement),
    code("invalid_request"),
  );
  for (const set of [matches.slice(0, STATEMENT_SET), matches.slice(STATEMENT_SET)])
    statement = (await b.run("accountant", "statements", "statement.match", { matches: set }, statement)).records[0];
  let posted = await b.post(statement, { date: "2026-11-01" });
  assert.equal(posted.records.filter((r) => r.kind === "journals").length, STATEMENT_SET);
  assert.equal(posted.records.find((r) => r.kind === "statements").data.status, "partial");
  posted = await b.post(statement, { date: "2026-11-01" });
  assert.equal(posted.records.find((r) => r.kind === "statements").data.status, "posted");
  assert.deepEqual(await b.bank("operating_cash"), [`2026-11-01 ${count * 100}`]);
  await assert.rejects(b.post(statement), code("statement_posted"));
  await assert.rejects(
    b.statement(
      "TOO-LONG",
      Array.from({ length: STATEMENT_ROWS + 1 }, () => ({ policyNumber: "X", commissionCents: 1 })),
    ),
    code("invalid_request"),
  );
});
