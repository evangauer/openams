import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { earnedTransfer, invoiceDue, trustPositions } from "@openams/contracts";
import { backend } from "./support/backend.mjs";
import { versioned } from "../dist/repository.js";
import { agencyBooks, code } from "./support/books.mjs";

test(`${backend}: a month with a cancellation ends at what the bank and the income really are`, async (t) => {
  const b = await agencyBooks(t, "agency-bill-month");
  const client = await b.account("Fictional Harbor Bakery");
  // $10,000 agency-billed at 12% with $300 tax and a $150 fee, paid in two installments.
  const { policy, commission: none } = await b.policy(client, "AB-1", "agency", 10_000, 12);
  assert.equal(none, undefined);
  const invoice = await b.invoice(policy, "INV-1", {
    premium: 10_000,
    tax: 300,
    fee: 150,
    commission: 1_200,
  });
  b.today = "2026-11-05";
  await b.pay(invoice, "receipt", 5_225, "CHK-101");
  b.today = "2026-11-20";
  await b.pay(invoice, "receipt", 5_225, "CHK-102");
  b.today = "2026-11-23";
  await b.pay(invoice, "carrier_payment", 8_800, "ACH-1", { method: "ach" });

  // The carrier cancels and gives $4,000 back.
  b.today = "2026-11-25";
  const cancelled = await b.run(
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
  assert.equal(cancelled.records[0].data.premiumCents, 1_000_000);
  assert.equal(cancelled.records[0].data.returnPremiumCents, 400_000);
  assert.ok(!cancelled.records.some((r) => r.kind === "commissions"));
  const back = await b.invoice(
    policy,
    "RET-1",
    { premium: 4_000, commission: 480 },
    { type: "return" },
  );
  // The refund goes out before the carrier's money is in: others' money covers it.
  await b.pay(back, "refund", 4_000, "CHK-9001");
  const [short] = trustPositions(await b.list("invoices"));
  assert.equal(short.held, 1_650_00 - 4_000_00);
  assert.equal(short.available, 0);
  b.today = "2026-11-28";
  await b.pay(back, "carrier_return", 3_520, "ACH-2", { method: "ach" });

  // A direct-bill policy at 10%, paid at 9%, accepted as final.
  const { policy: direct, commission } = await b.policy(client, "DB-1", "direct", 6_000, 10);
  assert.equal(commission.data.expectedCents, 60_000);
  let statement = await b.statement("NOV", [
    { policyNumber: "DB-1", premiumCents: 600_000, commissionCents: 54_000 },
  ]);
  statement = await b.match(statement, "row-1", commission, { accepted: true });
  const posted = await b.post(statement);
  const settled = posted.records.find((r) => r.kind === "commissions").data;
  assert.equal(settled.status, "reconciled");
  assert.deepEqual(
    [settled.expectedCents, settled.receivedCents, settled.differenceCents],
    [60_000, 54_000, -6_000],
  );
  assert.equal(
    posted.records.find((r) => r.kind === "statements").data.status,
    "posted",
  );

  const ledger = await b.ledger();
  assert.equal(ledger.trust_cash, 1_170_00);
  assert.equal(ledger.commission_income, -1_260_00);
  assert.equal(ledger.tax_payable, -300_00);
  assert.equal(ledger.fee_income, -150_00);
  assert.equal(ledger.accounts_receivable, 0);
  assert.equal(ledger.carrier_payable, 0);
  assert.equal(ledger.operating_cash, 540_00);
  assert.deepEqual(await b.bank("trust_cash"), [
    "2026-11-05 5225",
    "2026-11-20 5225",
    "2026-11-23 -8800",
    "2026-11-25 -4000",
    "2026-11-28 3520",
  ]);

  // The tax goes to the state and what the agency earned goes to operating.
  b.today = "2026-11-30";
  await b.payMany("tax", "FILING-11", [[invoice, 300]]);
  const { parts, total } = earnedTransfer(trustPositions(await b.list("invoices")));
  assert.equal(total, 870_00);
  await b.payMany(
    "operating",
    "SWEEP-11",
    parts.map((part) => [part.invoice, part.amountCents / 100]),
  );
  const after = await b.ledger();
  assert.equal(after.trust_cash, 0);
  assert.equal(after.tax_payable, 0);
  assert.equal(after.operating_cash, 540_00 + 870_00);
  assert.deepEqual((await b.bank("trust_cash")).slice(-2), [
    "2026-11-30 -300",
    "2026-11-30 -870",
  ]);
  for (const record of await b.list("invoices"))
    assert.deepEqual(invoiceDue(record.data), {
      client: 0,
      carrier: 0,
      tax: 0,
      operating: 0,
    });
  assert.equal(direct.data.status, "active");
});

test(`${backend}: one bank movement settles several invoices and returns, and is taken back whole`, async (t) => {
  const b = await agencyBooks(t, "agency-bill-movement");
  const client = await b.account("Fictional Mill Works");
  const other = await b.account("Fictional Orchard");
  const first = await b.policy(client, "M-1", "agency", 1_000, 10);
  const second = await b.policy(other, "M-2", "agency", 2_000, 10);
  const one = await b.invoice(first.policy, "M-INV-1", { premium: 1_000, commission: 100 });
  const two = await b.invoice(second.policy, "M-INV-2", { premium: 2_000, commission: 200 });
  const back = await b.invoice(
    first.policy,
    "M-RET-1",
    { premium: 400, commission: 40 },
    { type: "return" },
  );
  // The client's credit pays part of their invoice. The bank sees one check of $600.
  await b.payMany("client", "CHK-55", [[one, 1_000], [back, 400]], { method: "check" });
  assert.deepEqual(await b.bank("trust_cash"), ["2026-11-02 600"]);
  await b.pay(two, "receipt", 2_000, "CHK-56");
  // The carrier is paid net of the return, for both clients at once.
  const id = randomUUID();
  const stale = await b.get(two);
  const parts = await Promise.all(
    [[one, 900], [two, 1_800], [back, 360]].map(async ([record, dollars]) => ({
      invoiceId: record.id,
      version: (await b.get(record)).version,
      amountCents: dollars * 100,
    })),
  );
  const movement = {
    party: "carrier",
    date: b.today,
    method: "ach",
    reference: "REMIT-11",
    parts,
  };
  const paid = await b.run("accountant", "payments", "payment.recordMany", movement, undefined, { id });
  assert.equal(
    (await b.run("accountant", "payments", "payment.recordMany", movement, undefined, { id })).replayed,
    true,
  );
  assert.equal(paid.records.filter((r) => r.kind === "journals").length, 1);
  assert.deepEqual(await b.bank("trust_cash"), [
    "2026-11-02 2000",
    "2026-11-02 600",
    "2026-11-02 -2340",
  ]);
  assert.equal((await b.ledger()).carrier_payable, 0);
  // Someone else's screen still shows the invoice as it was.
  await assert.rejects(
    b.run("accountant", "payments", "payment.recordMany", {
      ...movement,
      party: "operating",
      parts: [{ invoiceId: stale.id, version: stale.version, amountCents: 100 }],
    }),
    code("stale_record"),
  );
  // The bank refuses the payment: every invoice it settled is open again.
  b.today = "2026-11-04";
  const part = paid.records.find((r) => r.kind === "payments" && r.data.invoiceId === two.id);
  assert.equal(part.data.movement.netCents, -2_340_00);
  await b.run("accountant", "payments", "payment.reverse", { date: b.today }, part);
  for (const [record, cents] of [[one, 900_00], [two, 1_800_00], [back, 360_00]])
    assert.equal(invoiceDue((await b.get(record)).data).carrier, cents);
  assert.equal((await b.ledger()).trust_cash, 2_600_00);
  await assert.rejects(
    b.run("accountant", "payments", "payment.reverse", { date: b.today }, await b.get(part)),
    code("already_reversed"),
  );
  // All or nothing: one amount too high saves no part.
  const before = (await b.list("payments")).length;
  await assert.rejects(
    b.payMany("carrier", "REMIT-12", [[one, 900], [two, 1_800.01]]),
    code("overpayment"),
  );
  assert.equal((await b.list("payments")).length, before);
  // A credit applied in full moves no money and posts nothing.
  const three = await b.invoice(first.policy, "M-INV-3", { premium: 50 });
  const credit = await b.invoice(first.policy, "M-RET-2", { premium: 50 }, { type: "return" });
  const applied = await b.payMany("client", "Credit applied", [[three, 50], [credit, 50]], { method: "other" });
  assert.equal(applied.records.filter((r) => r.kind === "journals").length, 0);
  assert.equal(invoiceDue((await b.get(three)).data).client, 0);
  assert.equal((await b.ledger()).trust_cash, 2_600_00);
});

test(`${backend}: overpaid, repeated, refunded and wrongly placed payments are caught`, async (t) => {
  const b = await agencyBooks(t, "agency-bill-guards");
  const client = await b.account("Fictional Closing Studio");
  const { policy } = await b.policy(client, "G-1", "agency", 1_000, 10);
  const invoice = await b.invoice(policy, "G-INV", { premium: 1_000, fee: 50, commission: 100 });
  await assert.rejects(b.pay(invoice, "receipt", 1_055, "CHK-1"), code("overpayment"));
  await b.pay(invoice, "receipt", 1_055, "CHK-1", { allowCredit: true });
  assert.equal(invoiceDue((await b.get(invoice)).data).client, -5_00);
  const [position] = trustPositions(await b.list("invoices"));
  assert.equal(position.client, 5_00);
  assert.equal(position.available, 150_00);
  // Only what was overpaid goes back this way, all at once or in parts.
  await assert.rejects(b.pay(invoice, "refund", 6, "CHK-2"), code("no_credit"));
  await b.pay(invoice, "refund", 2, "CHK-2");
  assert.equal(invoiceDue((await b.get(invoice)).data).client, -3_00);
  await assert.rejects(b.pay(invoice, "refund", 4, "CHK-3"), code("no_credit"));
  await b.pay(invoice, "refund", 3, "CHK-3");
  assert.equal(invoiceDue((await b.get(invoice)).data).client, 0);
  // The receipt can't be taken back while the refund stands.
  const receipt = (await b.list("payments")).find((p) => p.data.kind === "receipt");
  await assert.rejects(
    b.run("accountant", "payments", "payment.reverse", { date: b.today }, receipt),
    code("reverse_refund_first"),
  );
  for (const [kind, reason] of [
    ["carrier_return", "wrong_payment_kind"],
    ["tax_payment", "overpayment"],
    ["transfer", null],
  ])
    if (reason) await assert.rejects(b.pay(invoice, kind, 10, "X"), code(reason));
    else {
      await assert.rejects(b.pay(invoice, kind, 150.01, "X"), code("overpayment"));
      await b.pay(invoice, kind, 150, "SWEEP", { method: "ach" });
    }
  await assert.rejects(
    b.run("accountant", "invoices", "invoice.void", {}, await b.get(invoice)),
    code("reverse_payments_first"),
  );

  // One check, entered twice by two people.
  const next = await b.invoice(policy, "G-INV-2", { premium: 800 });
  const paid = await b.pay(next, "receipt", 400, "CHK 77");
  await assert.rejects(b.pay(next, "receipt", 400, "chk77"), code("duplicate_payment"));
  await b.pay(next, "receipt", 100, "check");
  await b.pay(next, "receipt", 100, "check");
  // It bounced and was deposited again.
  await b.run(
    "accountant",
    "payments",
    "payment.reverse",
    { date: b.today },
    paid.records.find((r) => r.kind === "payments"),
  );
  await b.pay(next, "receipt", 400, "CHK 77");
  await assert.rejects(
    b.run("pat", "payments", "payment.recordMany", { party: "client" }),
    code("permission_denied"),
  );
  await assert.rejects(
    b.payMany("client", "CHK-78", [[next, 100], [next, 100]]),
    code("duplicate_reference"),
  );
  // A return needs its own direction, and commission inside its premium.
  await assert.rejects(
    b.invoice(policy, "G-RET", { premium: 10, commission: 11 }, { type: "return" }),
    code("invalid_commission"),
  );
  const back = await b.invoice(policy, "G-RET-2", { premium: 100 }, { type: "return" });
  await assert.rejects(b.pay(back, "receipt", 100, "X"), code("wrong_payment_kind"));
  await b.run("accountant", "invoices", "invoice.void", {}, back);
  assert.equal((await b.ledger()).carrier_payable, -1_700_00);
});

test(`${backend}: a draft invoice is put away without touching the books, and its number is free again`, async (t) => {
  const b = await agencyBooks(t, "agency-bill-drafts");
  const client = await b.account("Fictional Draft Works");
  const { policy } = await b.policy(client, "DR-1", "agency", 100, 10);
  const other = (await b.policy(client, "DR-2", "agency", 100, 10)).policy;
  const draft = async (term, number) =>
    (
      await b.run("accountant", "invoices", "create", {
        accountId: client.id,
        policyId: term.id,
        number,
        issueDate: b.today,
        dueDate: b.today,
        commissionCents: 10_00,
        lines: [{ type: "premium", description: "Premium", amountCents: 100_00 }],
      })
    ).records[0];
  const mistake = await draft(policy, "DR-INV-1");
  // A policy with invoices stays agency-billed. The message says to void them.
  await assert.rejects(
    b.run("manager", "policies", "policy.correct", { billing: "direct" }, policy),
    code("policy_in_use"),
  );
  await assert.rejects(
    b.run("accountant", "invoices", "invoice.void", {}, mistake, { reason: "" }),
    code("reason_required"),
  );
  await assert.rejects(
    b.run("pat", "invoices", "invoice.void", {}, mistake),
    code("permission_denied"),
  );
  // Closed books don't matter: nothing is posted.
  await b.run("accountant", "accounting", "accounting.close", { through: "2026-11-01" });
  const { records } = await b.run("accountant", "invoices", "invoice.void", {}, mistake);
  assert.deepEqual(records.map((r) => [r.kind, r.data.status, !!r.archivedAt]), [["invoices", "draft", true]]);
  assert.deepEqual(await b.list("journals"), []);
  assert.deepEqual(await b.list("invoices"), []);
  await assert.rejects(
    b.run("accountant", "invoices", "invoice.post", {}, records[0]),
    code("not_found"),
  );
  // The number is free, whether the draft was voided, renumbered or went with its policy.
  const again = await draft(other, "DR-INV-1");
  await assert.rejects(draft(other, "dr-inv-1"), code("duplicate_record"));
  const renumbered = (
    await b.run("accountant", "invoices", "update", { number: "DR-INV-2" }, again)
  ).records[0];
  await b.run("manager", "policies", "policy.void", {}, other);
  assert.ok((await b.get(renumbered)).archivedAt);
  await draft(policy, "DR-INV-1");
  const last = await draft(policy, "DR-INV-2");
  // A posted invoice keeps its number, and voiding it is still a posting of its own.
  const posted = await b.run("accountant", "invoices", "invoice.post", {}, last);
  await b.run("accountant", "invoices", "invoice.void", {}, posted.records.find((r) => r.kind === "invoices"));
  assert.equal((await b.list("journals")).length, 2);
  await assert.rejects(draft(policy, "DR-INV-2"), code("duplicate_record"));
  // An earlier version left a draft every number it ever had. Those are free as well.
  const [away, renamed] = [await draft(policy, "DR-INV-6"), (await b.list("invoices")).find((r) => r.data.number === "DR-INV-1")];
  await b.run("accountant", "invoices", "invoice.void", {}, away);
  await b.repository.transact(b.tenantId, async (tx) => {
    await tx.unique("invoice:dr-inv-6", away.id);
    await tx.unique("invoice:dr-inv-7", renamed.id);
  });
  for (const number of ["DR-INV-6", "DR-INV-7"]) {
    const free = await draft(policy, number);
    await assert.rejects(draft(policy, number), code("duplicate_record"));
    await b.run("accountant", "invoices", "invoice.void", {}, free);
  }
  await assert.rejects(draft(policy, "DR-INV-1"), code("duplicate_record"));
  // Without invoices the policy can be direct bill.
  await b.run("accountant", "invoices", "invoice.void", {}, (await b.list("invoices")).find((r) => r.data.number === "DR-INV-1"));
  const direct = await b.run("manager", "policies", "policy.correct", { billing: "direct" }, policy);
  assert.equal(direct.records.find((r) => r.kind === "policies").data.billing, "direct");
});

test(`${backend}: one client's money never settles another client's invoice`, async (t) => {
  const b = await agencyBooks(t, "agency-bill-clients");
  const billed = async (name, number) => {
    const account = await b.account(name);
    const { policy } = await b.policy(account, number, "agency", 1_000, 10);
    return { account, policy };
  };
  const mill = await billed("Fictional Mill Works", "C-1");
  const orchard = await billed("Fictional Orchard", "C-2");
  const paid = await b.invoice(mill.policy, "C-INV-1", { premium: 1_000, commission: 100 });
  await b.pay(paid, "receipt", 1_050, "CHK-1", { allowCredit: true });
  const owed = await b.invoice(orchard.policy, "C-INV-2", { premium: 50 });
  const back = await b.invoice(mill.policy, "C-RET-1", { premium: 50 }, { type: "return" });
  // A credit, a return or one check: none of them reaches over to the other client.
  for (const parts of [
    [[paid, -50], [owed, 50]],
    [[back, 50], [owed, 50]],
  ])
    await assert.rejects(
      b.payMany("client", "Credit applied", parts, { method: "other" }),
      code("one_client"),
    );
  const more = await b.invoice(mill.policy, "C-INV-3", { premium: 50 });
  await assert.rejects(b.payMany("client", "CHK-2", [[more, 50], [owed, 50]]), code("one_client"));
  assert.equal(invoiceDue((await b.get(paid)).data).client, -50_00);
  assert.equal(invoiceDue((await b.get(owed)).data).client, 50_00);
  assert.deepEqual(await b.bank("trust_cash"), ["2026-11-02 1050"]);
  // Two records of one client, merged, are one client.
  await b.run(
    "manager",
    "accounts",
    "account.consolidate",
    { targetId: mill.account.id, targetVersion: (await b.get(mill.account)).version },
    await b.get(orchard.account),
  );
  await b.payMany("client", "Credit applied", [[paid, -50], [owed, 50]], { method: "other" });
  assert.equal(invoiceDue((await b.get(owed)).data).client, 0);
});

test(`${backend}: an invoice posts on the date given, and money still settles for a client who left`, async (t) => {
  const b = await agencyBooks(t, "agency-bill-dates");
  const client = await b.account("Fictional Former Client");
  const { policy } = await b.policy(client, "D-1", "agency", 1_000, 10);
  const draft = (
    await b.run("accountant", "invoices", "create", {
      accountId: client.id,
      policyId: policy.id,
      number: "D-INV",
      issueDate: "2026-10-31",
      dueDate: "2026-11-15",
      commissionCents: 10_000,
      lines: [{ type: "premium", description: "Premium", amountCents: 100_000 }],
    })
  ).records[0];
  await assert.rejects(
    b.run("accountant", "invoices", "invoice.post", { date: "2026-11-03" }, draft),
    code("future_transaction"),
  );
  const posted = await b.run("accountant", "invoices", "invoice.post", { date: "2026-10-31" }, draft);
  assert.equal(posted.records.find((r) => r.kind === "invoices").data.postingDate, "2026-10-31");
  assert.equal(posted.records.find((r) => r.kind === "journals").data.date, "2026-10-31");
  const { commission } = await b.policy(client, "D-2", "direct", 1_000, 10);
  await b.run("manager", "accounts", "archive", {}, await b.get(client));
  await b.pay(posted.records[0], "receipt", 1_000, "CHK-5");
  let statement = await b.statement("LATE", [
    { policyNumber: "D-2", premiumCents: 100_000, commissionCents: 10_000 },
  ]);
  statement = await b.match(statement, "row-1", commission);
  await b.post(statement);
  assert.equal((await b.ledger()).commission_income, -200_00);
  // Nothing new starts for them.
  await assert.rejects(
    b.run("accountant", "invoices", "create", {
      accountId: client.id,
      policyId: policy.id,
      number: "D-INV-2",
      issueDate: b.today,
      dueDate: b.today,
      lines: [{ type: "fee", description: "Fee", amountCents: 100 }],
    }),
    code("not_found"),
  );
});

test(`${backend}: a draft from before returns existed can still be edited and posted`, async (t) => {
  const b = await agencyBooks(t, "older-draft");
  const client = await b.account("Fictional Pier Bakery");
  const { policy } = await b.policy(client, "AB-1", "agency", 1_000, 10);
  const { records } = await b.run("accountant", "invoices", "create", {
    accountId: client.id,
    policyId: policy.id,
    number: "INV-1",
    issueDate: b.today,
    dueDate: b.today,
    commissionCents: 10_000,
    lines: [{ type: "premium", description: "Fictional premium", amountCents: 100_000 }],
  });
  const { version: _version, ...draft } = records[0];
  const added = ["type", "taxPaidCents", "transferredCents", "producerPaidCents", "producerId"];
  const older = versioned({
    ...draft,
    revision: draft.revision + 1,
    data: Object.fromEntries(Object.entries(draft.data).filter(([key]) => !added.includes(key))),
  });
  await b.repository.transact(b.tenantId, async (tx) => tx.put(older));
  // The form sends every field it shows, empty ones included.
  const edited = await b.run(
    "accountant",
    "invoices",
    "update",
    { ...draft.data, type: "invoice", notes: "Fictional note" },
    older,
  );
  assert.equal(edited.records[0].data.notes, "Fictional note");
  await assert.rejects(
    b.run("accountant", "invoices", "update", { transferredCents: 100 }, edited.records[0]),
    code("immutable_field"),
  );
  const posted = await b.run("accountant", "invoices", "invoice.post", {}, edited.records[0]);
  assert.equal(posted.records[0].data.status, "posted");
});
