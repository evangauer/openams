import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commissionRemaining,
  earnedTransfer,
  invoiceDue,
  invoiceTotals,
  invoiceTrust,
  producerShare,
  trustPositions,
} from "@openams/contracts";
import { AmsError } from "../dist/repository.js";
import { backend } from "./support/backend.mjs";
import { agencyBooks } from "./support/books.mjs";

/** The same sequence every time, so a failing month can be run again. */
function dice(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const between = (low, high) => low + Math.floor(next() * (high - low + 1));
  return { chance: (part) => next() < part, between, pick: (items) => items[between(0, items.length - 1)] };
}
const sum = (items, cents) => items.reduce((total, item) => total + cents(item), 0);
const way = ({ data }) => (data.type === "return" ? -1 : 1);

/** What the records say every account should hold, without looking at a posting. */
async function expected(b) {
  const invoices = await b.list("invoices");
  const posted = invoices.filter(({ data }) => data.status === "posted");
  const commissions = await b.list("commissions");
  const pay = (await b.list("producerpay")).filter(({ data }) => data.status !== "void");
  const payTotal = (status) =>
    sum(pay.filter(({ data }) => data.status === status), ({ data }) => data.totalCents);
  const due = (party) => sum(posted, (i) => way(i) * invoiceDue(i.data)[party]);
  const received = sum(commissions, ({ data }) => data.receivedCents);
  assert.equal(
    sum([...invoices, ...commissions], ({ data }) => data.producerPaidCents ?? 0),
    payTotal("approved") + payTotal("paid"),
  );
  return {
    trust_cash: sum(invoices, ({ data }) => invoiceTrust(data)),
    accounts_receivable: due("client"),
    carrier_payable: -due("carrier"),
    tax_payable: -due("tax"),
    commission_income: -received - sum(posted, (i) => way(i) * i.data.commissionCents),
    fee_income: -sum(posted, (i) => way(i) * invoiceTotals(i.data).fee),
    operating_cash:
      received + sum(invoices, (i) => way(i) * (i.data.transferredCents ?? 0)) - payTotal("paid"),
    producer_expense: payTotal("approved") + payTotal("paid"),
    producer_payable: -payTotal("approved"),
  };
}

/** Everything that can happen to money, on whichever fictional records allow it. */
function events(b, { chance, between, pick }, accounts) {
  let number = 0;
  let day = 2;
  const accountant = (...command) => b.run("accountant", ...command);
  const one = async (kind, allowed) => pick((await b.list(kind)).filter(({ data }) => allowed(data)));
  const on = async (kind, action, allowed, data = () => ({})) => {
    const record = await one(kind, allowed);
    if (record) await accountant(kind, action, data(record), record);
  };
  const part = (cents) => Math.sign(cents) * (chance(0.5) ? Math.abs(cents) : between(1, Math.abs(cents)));
  const movement = (party, parts) =>
    accountant("payments", "payment.recordMany", {
      party,
      date: b.today,
      method: "ach",
      reference: `REF-${++number}`,
      allowCredit: true,
      parts: parts.map(({ invoice, amountCents }) => ({
        invoiceId: invoice.id,
        version: invoice.version,
        amountCents,
      })),
    });
  return {
    policy: () =>
      b.policy(pick(accounts), `P-${++number}`, pick(["agency", "agency", "direct"]), between(100, 9_000), between(5, 20)),
    invoice: async () => {
      const policy = await one("policies", ({ billing }) => billing === "agency");
      if (policy)
        await b.invoice(
          policy,
          `I-${++number}`,
          { premium: between(500, 9_000), tax: between(0, 90), fee: between(0, 90), commission: between(0, 500) },
          { type: chance(0.35) ? "return" : "invoice" },
        );
    },
    pay: async () => {
      const party = pick(["client", "client", "client", "carrier", "tax", "operating"]);
      const parts = (await b.list("invoices"))
        .map((invoice) => ({ invoice, amountCents: part(invoiceDue(invoice.data)[party]) }))
        .filter(({ amountCents }) => amountCents && chance(0.5))
        .map((item) =>
          party === "client" && item.amountCents > 0 && chance(0.1)
            ? { ...item, amountCents: item.amountCents + between(1, 5_000) }
            : item,
        );
      if (parts.length) await movement(party, parts);
    },
    transfer: async () => {
      const { parts } = earnedTransfer(trustPositions(await b.list("invoices")));
      if (parts.length) await movement("operating", parts);
    },
    reversePayment: () =>
      on("payments", "payment.reverse", (p) => p.status === "posted" && !p.reversedPaymentId, () => ({ date: b.today })),
    voidInvoice: () => on("invoices", "invoice.void", (i) => i.status === "posted"),
    receive: () =>
      on("commissions", "commission.receive", (c) => commissionRemaining(c), ({ data }) => ({
        amountCents: part(commissionRemaining(data)),
        date: b.today,
        statementReference: `ST-${++number}`,
      })),
    adjust: () =>
      on("commissions", "commission.adjust", () => true, () => ({
        date: b.today,
        premiumDeltaCents: -between(1, 5_000),
        commissionDeltaCents: -between(1, 900),
        sourceReference: "Fictional notice",
      })),
    reverseReceipt: () =>
      on("journals", "journal.reverseCommission", (j) => j.sourceKind === "commissions" && !j.reversalOf, () => ({
        date: b.today,
        sourceReference: "Fictional bank notice",
      })),
    approve: async () => {
      const [settings] = await b.list("accounting");
      const policies = new Map((await b.list("policies")).map((policy) => [policy.id, policy]));
      const lines = [...(await b.list("commissions")), ...(await b.list("invoices"))]
        .map((record) => ({
          kind: record.kind,
          recordId: record.id,
          version: record.version,
          amountCents: producerShare(record, policies.get(record.data.policyId), settings.data).owedCents,
        }))
        .filter(({ amountCents }) => amountCents);
      if (lines.length)
        await accountant("producerpay", "producerpay.approve", {
          producerId: "pat",
          number: `PAY-${++number}`,
          through: b.today,
          date: b.today,
          lines,
        });
    },
    payProducer: () =>
      on("producerpay", "producerpay.pay", (p) => p.status === "approved", () => ({ date: b.today, method: "ach" })),
    voidProducerPay: () => on("producerpay", "producerpay.void", (p) => p.status !== "void"),
    nextDay: () => {
      if (day < 28) b.today = `2026-11-${String(++day).padStart(2, "0")}`;
    },
  };
}

// Firestore's emulator is slower, and it is the rules that are tested here.
for (const seed of backend === "sqlite" ? [1, 2, 3, 4, 5, 6, 7, 8] : [1])
  test(`${backend}: whatever happens in month ${seed}, the ledger agrees with the records`, async (t) => {
    const b = await agencyBooks(t, `ledger-agreement-${seed}`);
    const roll = dice(seed);
    await b.run("manager", "accounting", "accounting.configure", {
      producers: [{ producerId: "pat", newShareBps: 3_333, renewalShareBps: 2_500 }],
    });
    const month = events(b, roll, [await b.account("Fictional Bakery"), await b.account("Fictional Mill")]);
    const often = ["policy", "invoice", "invoice", "invoice", "pay", "pay", "pay", "pay", "nextDay"];
    const names = [...Object.keys(month), ...often];
    const happened = [];
    for (let step = 0; step < 90; step += 1) {
      const name = step < 3 ? "policy" : roll.pick(names);
      try {
        await month[name]();
        happened.push(name);
      } catch (error) {
        // A refusal has to leave everything as it was.
        if (!(error instanceof AmsError) || error.status >= 500) throw error;
      }
      if (step % 10 !== 9) continue;
      const ledger = await b.ledger();
      for (const [account, cents] of Object.entries(await expected(b)))
        assert.equal(
          (ledger[account] ?? 0) + 0,
          cents + 0,
          `${account} after ${happened.join(", ")}`,
        );
    }
  });
