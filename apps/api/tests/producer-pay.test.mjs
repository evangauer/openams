import assert from "node:assert/strict";
import { test } from "node:test";
import { producerShare } from "@openams/contracts";
import { backend } from "./support/backend.mjs";
import { agencyBooks, code } from "./support/books.mjs";

const settings = async (b) => (await b.list("accounting"))[0];
const rates = async (b, producers) =>
  b.run("manager", "accounting", "accounting.configure", { producers }, await settings(b));
/** What a producer is owed, as the pay page works it out. */
async function owed(b, producerId = "pat") {
  const accounting = (await settings(b))?.data;
  const policies = new Map((await b.list("policies")).map((p) => [p.id, p]));
  return [...(await b.list("commissions")), ...(await b.list("invoices"))]
    .map((record) => ({
      record,
      ...producerShare(record, policies.get(record.data.policyId), accounting),
    }))
    .filter((share) => share.producerId === producerId && share.owedCents);
}
const total = (shares) => shares.reduce((sum, share) => sum + share.owedCents, 0);
const statement = async (b, number, shares, extra) =>
  (
    await b.run("accountant", "producerpay", "producerpay.approve", {
      producerId: "pat",
      number,
      through: b.today,
      date: b.today,
      lines: shares.map(({ record, owedCents }) => ({
        kind: record.kind,
        recordId: record.id,
        version: record.version,
        amountCents: owedCents,
      })),
      ...extra,
    })
  ).records.find((r) => r.kind === "producerpay");
/** The fictional month: a cancelled agency-bill policy and a commission paid short. */
async function month(b) {
  const client = await b.account("Fictional Harbor Bakery");
  const { policy } = await b.policy(client, "AB-1", "agency", 10_000, 12);
  const invoice = await b.invoice(policy, "INV-1", {
    premium: 10_000,
    tax: 300,
    fee: 150,
    commission: 1_200,
  });
  b.today = "2026-11-05";
  await b.pay(invoice, "receipt", 5_225, "CHK-101");
  const halfway = await owed(b);
  b.today = "2026-11-20";
  await b.pay(invoice, "receipt", 5_225, "CHK-102");
  b.today = "2026-11-25";
  await b.run(
    "manager",
    "policies",
    "policy.cancel",
    {
      effectiveDate: "2026-11-25",
      sourceReference: "Fictional notice",
      returnPremiumCents: 400_000,
    },
    policy,
  );
  const back = await b.invoice(
    policy,
    "RET-1",
    { premium: 4_000, commission: 480 },
    { type: "return" },
  );
  await b.pay(back, "refund", 4_000, "CHK-9001");
  const { policy: direct, commission } = await b.policy(client, "DB-1", "direct", 6_000, 10);
  let received = await b.statement("NOV", [
    { policyNumber: "DB-1", premiumCents: 600_000, commissionCents: 54_000 },
  ]);
  received = await b.match(received, "row-1", commission, { accepted: true });
  await b.post(received);
  return { client, policy, invoice, back, direct, commission, halfway };
}

test(`${backend}: the month owes the producer 40% of what the agency kept, and is paid once`, async (t) => {
  const b = await agencyBooks(t, "producer-month");
  await rates(b, [{ producerId: "pat", newShareBps: 4_000, renewalShareBps: 2_500 }]);
  const { halfway, invoice, commission } = await month(b);
  // Nothing is earned on an invoice until the client has paid all of it.
  assert.deepEqual(halfway, []);
  const shares = await owed(b);
  assert.deepEqual(
    shares.map((s) => s.owedCents).sort((x, y) => x - y),
    [-19_200, 21_600, 48_000],
  );
  assert.equal(total(shares), 50_400);

  b.today = "2026-11-30";
  const approved = await statement(b, "2026-11", shares);
  assert.equal(approved.data.totalCents, 50_400);
  assert.equal(approved.data.producerName, "Fictional pat");
  assert.deepEqual(await owed(b), []);
  let ledger = await b.ledger();
  assert.equal(ledger.producer_expense, 50_400);
  assert.equal(ledger.producer_payable, -50_400);
  // Approved lines can't be paid twice, and the invoice can't be voided under them.
  await assert.rejects(statement(b, "2026-11b", shares), code("stale_record"));
  const current = await b.get(invoice);
  await assert.rejects(
    statement(b, "2026-11c", [{ record: current, owedCents: 100 }]),
    code("nothing_owed"),
  );

  const bank = (await b.ledger()).operating_cash ?? 0;
  await assert.rejects(
    b.run("accountant", "producerpay", "producerpay.pay", { date: "2026-11-29", method: "ach" }, approved),
    code("invalid_date"),
  );
  const paid = (
    await b.run(
      "accountant",
      "producerpay",
      "producerpay.pay",
      { date: b.today, method: "ach", reference: "ACH-77" },
      approved,
    )
  ).records.find((r) => r.kind === "producerpay");
  assert.equal(paid.data.status, "paid");
  ledger = await b.ledger();
  assert.equal(ledger.producer_payable, 0);
  assert.equal(ledger.operating_cash - bank, -50_400);

  // A new rate leaves what was paid alone.
  await rates(b, [{ producerId: "pat", newShareBps: 5_000, renewalShareBps: 5_000 }]);
  assert.deepEqual(await owed(b), []);
  assert.equal((await b.get(commission)).data.producerShareBps, 4_000);

  // Voiding takes the payment and the expense back, and the lines are owed again.
  b.today = "2026-12-02";
  const voided = await b.run("accountant", "producerpay", "producerpay.void", {}, paid);
  assert.equal(voided.records.find((r) => r.kind === "producerpay").data.status, "void");
  ledger = await b.ledger();
  assert.deepEqual(
    [ledger.producer_expense, ledger.producer_payable, ledger.operating_cash - bank],
    [0, 0, 0],
  );
  assert.equal(total(await owed(b)), 63_000);
  await assert.rejects(
    b.run("accountant", "producerpay", "producerpay.void", {}, await b.get(paid)),
    code("invalid_state"),
  );
});

test(`${backend}: a renewal, a dated rate and a share set by hand each pay as they should`, async (t) => {
  const b = await agencyBooks(t, "producer-rates");
  await rates(b, [
    { producerId: "pat", newShareBps: 4_000, renewalShareBps: 2_500 },
    { producerId: "pat", from: "2026-12-01", newShareBps: 3_000, renewalShareBps: 1_000 },
  ]);
  const client = await b.account("Fictional Orchard Supply");
  const pay = async (number, dollars, extra) => {
    const { commission, policy } = await b.policy(client, number, "direct", dollars, 10, extra);
    const s = await b.match(
      await b.statement(`S-${policy.id}`, [
        {
          policyNumber: number,
          premiumCents: dollars * 100,
          commissionCents: dollars * 10,
          effectiveDate: policy.data.effectiveDate,
          transactionDate: policy.data.effectiveDate,
          transaction: commission.data.transaction,
        },
      ]),
      "row-1",
      commission,
    );
    await b.post(s);
    return { commission: await b.get(commission), policy };
  };
  const share = async (record) => (await owed(b)).find((s) => s.record.id === record.id);
  const sale = await pay("N-1", 1_000);
  assert.equal((await share(sale.commission)).owedCents, 4_000);
  const later = await pay("N-2", 1_000, {
    effectiveDate: "2026-12-01",
    expirationDate: "2027-12-01",
  });
  assert.equal((await share(later.commission)).owedCents, 3_000);
  const renewal = await pay("N-1", 1_000, {
    effectiveDate: "2027-11-01",
    expirationDate: "2028-11-01",
    previousPolicyId: sale.policy.id,
  });
  assert.equal((await share(renewal.commission)).owedCents, 1_000);

  // By hand: a share for one transaction, and none at all for the house.
  const allocate = async (record, data, who = "accountant") =>
    b.run(who, record.kind, record.kind === "invoices" ? "invoice.allocate" : "commission.allocate", data, await b.get(record));
  await allocate(sale.commission, { producerId: "pat", producerShareBps: 0 });
  assert.equal(await share(sale.commission), undefined);
  await allocate(sale.commission, { producerId: "pat", producerShareBps: 5_000 });
  const half = await share(sale.commission);
  assert.equal(half.owedCents, 5_000);
  const part = await statement(b, "P-1", [{ ...half, owedCents: 2_000 }]);
  assert.equal((await share(sale.commission)).owedCents, 3_000);
  await assert.rejects(
    allocate(sale.commission, { producerId: "lee", producerShareBps: 5_000 }),
    code("producer_statement_first"),
  );
  await b.run("accountant", "producerpay", "producerpay.void", {}, part);
  // The share set by hand stays when the statement goes.
  assert.equal((await b.get(sale.commission)).data.producerShareBps, 5_000);
  await allocate(sale.commission, { producerId: "lee", producerShareBps: 5_000 });
  assert.equal(await share(sale.commission), undefined);
  assert.equal(total(await owed(b, "lee")), 5_000);

  const { policy } = await b.policy(client, "AB-9", "agency", 1_000, 12);
  const invoice = await b.invoice(policy, "INV-9", { premium: 1_000, commission: 120 });
  assert.equal(invoice.data.producerId, "pat");
  await b.pay(invoice, "receipt", 1_000, "CHK-9");
  assert.equal((await share(invoice)).owedCents, 4_800);
  await assert.rejects(
    statement(b, "P-2", [await share(invoice)], { producerId: "lee" }),
    code("wrong_producer"),
  );
  await allocate(invoice, { producerId: null, producerShareBps: 0 });
  assert.equal(await share(invoice), undefined);
});

test(`${backend}: what a cancellation takes back comes off the next producer statement`, async (t) => {
  const b = await agencyBooks(t, "producer-clawback");
  await rates(b, [{ producerId: "pat", newShareBps: 4_000, renewalShareBps: 2_500 }]);
  const client = await b.account("Fictional Lakeside Print");
  const { policy } = await b.policy(client, "AB-1", "agency", 1_000, 10);
  const invoice = await b.invoice(policy, "INV-1", { premium: 1_000, commission: 100 });
  await b.pay(invoice, "receipt", 1_000, "CHK-1");
  await statement(b, "P-1", await owed(b));
  const back = await b.invoice(policy, "RET-1", { premium: 500, commission: 50 }, { type: "return" });
  await b.pay(back, "refund", 500, "CHK-2");
  const less = await owed(b);
  assert.equal(total(less), -2_000);
  await assert.rejects(statement(b, "P-2", less), code("nothing_to_pay"));
  const next = await b.invoice(policy, "INV-2", { premium: 2_000, commission: 200 });
  await b.pay(next, "receipt", 2_000, "CHK-3");
  const settled = await statement(b, "P-2", await owed(b));
  assert.equal(settled.data.totalCents, 6_000);
  assert.deepEqual(await owed(b), []);
  await assert.rejects(statement(b, "p-2", []), (error) => error.status === 400 || !!error.code);
  // Someone who left is still paid.
  const last = await b.invoice(policy, "INV-3", { premium: 1_000, commission: 100 });
  await b.pay(last, "receipt", 1_000, "CHK-4");
  b.members.find((m) => m.id === "pat").active = false;
  const final = await statement(b, "P-3", await owed(b));
  assert.equal(final.data.totalCents, 4_000);
  // And an invoice on a policy they sold can still be made.
  assert.equal(
    (await b.invoice(policy, "INV-4", { premium: 100, commission: 10 })).data.producerId,
    "pat",
  );
  await assert.rejects(
    b.run("pat", "producerpay", "producerpay.void", {}, final),
    (error) => error.code === "permission_denied" || error.code === "membership_required",
  );
});

test(`${backend}: a closed month refuses postings until a manager reopens it`, async (t) => {
  const b = await agencyBooks(t, "month-close");
  const client = await b.account("Fictional Mill Street Cafe");
  const { policy } = await b.policy(client, "AB-1", "agency", 1_000, 10);
  const invoice = await b.invoice(policy, "INV-1", { premium: 1_000, commission: 100 });
  b.today = "2026-12-03";
  const close = async (through, who = "accountant") =>
    b.run(who, "accounting", "accounting.close", { through }, await settings(b));
  await assert.rejects(close("2026-12-03"), code("invalid_date"));
  await close("2026-11-30");
  await assert.rejects(close("2026-11-15"), code("already_closed"));
  const before = await b.ledger();
  const late = { date: "2026-11-30" };
  await assert.rejects(b.pay(invoice, "receipt", 1_000, "CHK-1", late), code("period_closed"));
  await assert.rejects(
    b.payMany("client", "CHK-1", [[invoice, 1_000]], late),
    code("period_closed"),
  );
  await assert.rejects(
    b.run("accountant", "invoices", "invoice.void", late, await b.get(invoice)),
    code("period_closed"),
  );
  assert.deepEqual(await b.ledger(), before);
  assert.equal((await b.get(invoice)).version, invoice.version);
  await b.pay(invoice, "receipt", 400, "CHK-1");

  const reopen = async (who, through, extra) =>
    b.run(who, "accounting", "accounting.reopen", { through }, await settings(b), extra);
  await assert.rejects(reopen("accountant", null), code("permission_denied"));
  await assert.rejects(reopen("manager", null, { reason: "" }), code("reason_required"));
  await assert.rejects(reopen("manager", "2026-11-30"), code("not_closed"));
  await reopen("manager", null);
  await b.pay(invoice, "receipt", 600, "CHK-2", late);
  const { data } = await settings(b);
  assert.equal(data.closedThrough, null);
  assert.deepEqual(
    data.closes.map((c) => [c.action, c.through, c.by]),
    [
      ["close", "2026-11-30", "accountant"],
      ["reopen", null, "manager"],
    ],
  );
});

test(`${backend}: rates, account names and exports keep one record, and only the right people change it`, async (t) => {
  const b = await agencyBooks(t, "accounting-setup");
  const rate = { producerId: "pat", newShareBps: 4_000, renewalShareBps: 2_500 };
  await assert.rejects(
    b.run("accountant", "accounting", "accounting.configure", { producers: [rate] }),
    code("permission_denied"),
  );
  await assert.rejects(rates(b, [rate, rate]), code("duplicate_rate"));
  await assert.rejects(rates(b, [{ ...rate, producerId: "nobody" }]), code("invalid_owner"));
  assert.deepEqual(await b.list("accounting"), []);
  await b.run("accountant", "accounting", "accounting.configure", {
    accountNames: { operating_cash: "Fictional Checking" },
  });
  // A second first save, or one from a stale screen, is refused.
  await assert.rejects(
    b.run("manager", "accounting", "accounting.configure", { producers: [rate] }),
    code("version_required"),
  );
  await rates(b, [rate]);
  const file = { format: "quickbooks_online", from: "2026-11-01", through: "2026-11-30", entries: 3, debitCents: 1 };
  await assert.rejects(
    b.run("accountant", "accounting", "accounting.export", { ...file, from: "2026-12-01" }, await settings(b)),
    code("invalid_date"),
  );
  await b.run("accountant", "accounting", "accounting.export", file, await settings(b));
  const all = await b.list("accounting");
  assert.equal(all.length, 1);
  assert.equal(all[0].id, "agency");
  assert.equal(all[0].data.accountNames.operating_cash, "Fictional Checking");
  assert.deepEqual(all[0].data.producers, [{ ...rate, from: null }]);
  assert.equal(all[0].data.exports[0].by, "accountant");
  for (const who of ["pat", "viewer"])
    await assert.rejects(
      b.run(who, "accounting", "accounting.close", { through: "2026-10-31" }, all[0]),
      code("permission_denied"),
    );
  for (const action of ["create", "update"])
    await assert.rejects(
      b.run("manager", "accounting", action, { producers: [] }, action === "update" ? all[0] : undefined),
      (error) => ["specialized_action_required", "immutable_record"].includes(error.code),
    );
});
