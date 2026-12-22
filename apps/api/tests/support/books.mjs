import { randomUUID } from "node:crypto";
import { AmsListSchema } from "@openams/contracts";
import { AmsService } from "../../dist/service.js";
import { openRepository } from "./backend.mjs";

/** A fictional agency with a clock to move, for tests that follow money over weeks. */
export async function agencyBooks(t, tenantId, { today = "2026-11-02" } = {}) {
  const repository = openRepository(":memory:");
  t.after(() => repository.close());
  const member = (id, role) => ({
    id,
    name: `Fictional ${id}`,
    email: `${id}@example.test`,
    role,
    active: true,
  });
  const members = [
    member("admin", "admin"),
    member("manager", "manager"),
    member("accountant", "accountant"),
    member("pat", "member"),
    member("lee", "member"),
    member("viewer", "viewer"),
  ];
  const books = { repository, members, tenantId, today };
  const service = new AmsService({
    repository,
    members: async () => members,
    now: () => new Date(`${books.today}T17:00:00Z`),
    timeZone: async () => "America/New_York",
  });
  books.service = service;
  books.as = (who) => ({
    tenantId,
    userId: who,
    name: `Fictional ${who}`,
    role: members.find((m) => m.id === who).role,
  });
  books.run = (who, kind, action, data = {}, record, extra = {}) =>
    service.execute(books.as(who), {
      id: randomUUID(),
      kind,
      action,
      data,
      reason: "Fictional reason",
      ...(record && { recordId: record.id, expectedVersion: record.version }),
      ...extra,
    });
  books.get = (record) => repository.get(tenantId, record.kind, record.id);
  books.list = async (kind) => {
    const items = [];
    let cursor;
    do {
      const page = await repository.list(
        tenantId,
        kind,
        AmsListSchema.parse({ limit: 500, ...(cursor && { cursor }) }),
      );
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  };
  /** Net debits by ledger account. Every journal has to balance on its own. */
  books.ledger = async () => {
    const totals = {};
    for (const { data } of await books.list("journals")) {
      let sum = 0;
      for (const entry of data.entries) {
        const net = entry.debitCents - entry.creditCents;
        totals[entry.ledgerAccount] = (totals[entry.ledgerAccount] ?? 0) + net;
        sum += net;
      }
      if (sum) throw new Error("A journal does not balance.");
    }
    return totals;
  };
  /** What a bank statement for one account would show, oldest first. */
  books.bank = async (account) => {
    const moves = new Map();
    for (const { id, data } of await books.list("journals"))
      for (const entry of data.entries)
        if (entry.ledgerAccount === account) {
          const key = `${data.movementId ?? id} ${data.date}`;
          const move = moves.get(key) ?? { date: data.date, cents: 0 };
          move.cents += entry.debitCents - entry.creditCents;
          moves.set(key, move);
        }
    return [...moves.values()]
      .sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents)
      .map((move) => `${move.date} ${move.cents / 100}`);
  };
  books.account = async (name) =>
    (await books.run("manager", "accounts", "create", { name })).records[0];
  books.policy = async (account, number, billing, dollars, percent, extra) => {
    const draft = (
      await books.run("manager", "policies", "create", {
        accountId: account.id,
        number,
        carrier: "Fictional Mutual",
        line: "General liability",
        billing,
        effectiveDate: "2026-11-01",
        expirationDate: "2027-11-01",
        premiumCents: dollars * 100,
        commissionBps: percent * 100,
        producerId: "pat",
        ...extra,
      })
    ).records[0];
    const issued = await books.run(
      "manager",
      "policies",
      "policy.issue",
      { sourceReference: "Fictional binder" },
      draft,
    );
    return {
      policy: issued.records.find((r) => r.kind === "policies"),
      commission: issued.records.find((r) => r.kind === "commissions"),
    };
  };
  /** Amounts in dollars. */
  books.invoice = async (policy, number, amounts, extra) => {
    const draft = (
      await books.run("accountant", "invoices", "create", {
        accountId: policy.data.accountId,
        policyId: policy.id,
        number,
        issueDate: books.today,
        dueDate: books.today,
        commissionCents: (amounts.commission ?? 0) * 100,
        lines: ["premium", "tax", "fee"]
          .filter((type) => amounts[type])
          .map((type) => ({
            type,
            description: `Fictional ${type}`,
            amountCents: amounts[type] * 100,
          })),
        ...extra,
      })
    ).records[0];
    return (
      await books.run("accountant", "invoices", "invoice.post", {}, draft)
    ).records.find((r) => r.kind === "invoices");
  };
  books.pay = async (invoice, kind, dollars, reference, extra) =>
    books.run(
      "accountant",
      "invoices",
      "payment.record",
      {
        kind,
        amountCents: Math.round(dollars * 100),
        date: books.today,
        method: "check",
        reference,
        ...extra,
      },
      await books.get(invoice),
    );
  /** One bank movement for several invoices. */
  books.payMany = async (party, reference, parts, extra) =>
    books.run("accountant", "payments", "payment.recordMany", {
      party,
      date: books.today,
      method: "ach",
      reference,
      parts: await Promise.all(
        parts.map(async ([invoice, dollars]) => ({
          invoiceId: invoice.id,
          version: (await books.get(invoice)).version,
          amountCents: Math.round(dollars * 100),
        })),
      ),
      ...extra,
    });
  books.statement = async (reference, rows, extra) =>
    (
      await books.run("accountant", "statements", "create", {
        carrier: "Fictional Mutual",
        reference,
        statementDate: books.today,
        sourceSha256: "a".repeat(64),
        rows: rows.map((row, index) => ({
          id: `row-${index + 1}`,
          effectiveDate: "2026-11-01",
          transactionDate: "2026-11-01",
          transaction: "new_business",
          ...row,
        })),
        ...extra,
      })
    ).records[0];
  books.match = async (statement, rowId, commission, extra) => {
    const current = commission && (await books.get(commission));
    return books
      .run(
        "accountant",
        "statements",
        "statement.match",
        {
          rowId,
          ...(current && {
            commissionId: current.id,
            expectedCommissionVersion: current.version,
          }),
          ...extra,
        },
        await books.get(statement),
      )
      .then((result) => result.records.find((r) => r.kind === "statements"));
  };
  books.post = async (statement, data = {}) =>
    books.run(
      "accountant",
      "statements",
      "statement.post",
      data,
      await books.get(statement),
    );
  return books;
}
export const code = (expected) => (error) => {
  if (error.code !== expected)
    throw new Error(`Expected ${expected}, got ${error.code}: ${error.message}`);
  return true;
};
