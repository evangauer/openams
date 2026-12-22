import {
  PRODUCER_LINES,
  paymentParty,
  producerRate,
  producerShare,
  type AmsData,
} from "@openams/contracts";
import { accountNamer } from "./account-identity-model";
import { settledBy } from "./agency-bill-model";
import { human, type AmsMember, type AmsRecord, type Book } from "./model";

type Commission = AmsRecord<"commissions">;
type Invoice = AmsRecord<"invoices">;
type Policy = AmsRecord<"policies">;
export type ProducerStatement = AmsRecord<"producerpay">;
export const accountingOf = (book: Book) =>
  ((book.accounting || []) as AmsRecord<"accounting">[]).find(
    (record) => record.id === "agency",
  );
export const statementsOf = (book: Book) =>
  ((book.producerpay || []) as ProducerStatement[])
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** One transaction a producer is owed for, or owes the agency for. */
export interface PayLine {
  source: Commission | Invoice;
  policy: Policy | undefined;
  account: string;
  what: string;
  commissionCents: number;
  shareBps: number;
  /** Owed on this transaction for money received up to the chosen day. */
  amountCents: number;
}
export interface ProducerBalance {
  /** null: commission on policies without a producer. */
  producerId: string | null;
  name: string;
  lines: PayLine[];
  owedCents: number;
  /** Commission received without a rate or share, so nothing is owed on it. */
  unratedCents: number;
}
export const memberName = (members: AmsMember[], id: string | null) =>
  id
    ? (members.find((member) => member.id === id)?.name ?? "Former producer")
    : "No producer";

/** Who earns a transaction and at what share, today. */
export const shareOf = (book: Book, source: Commission | Invoice) =>
  producerShare(
    source,
    ((book.policies || []) as Policy[]).find(
      (policy) => policy.id === source.data.policyId,
    ),
    accountingOf(book)?.data,
  );
/** What was received or settled after a day, by commission and by invoice. */
function laterMoney(book: Book, through: string) {
  const later = new Map<string, number>();
  const add = (key: string, cents: number) =>
    later.set(key, (later.get(key) ?? 0) + cents);
  for (const { data } of (book.journals || []) as AmsRecord<"journals">[])
    if (data.date > through && data.sourceKind === "commissions")
      for (const entry of data.entries)
        if (entry.ledgerAccount === "commission_income")
          add(`commissions/${data.sourceId}`, entry.creditCents - entry.debitCents);
  const invoices = new Map(
    ((book.invoices || []) as Invoice[]).map((invoice) => [invoice.id, invoice]),
  );
  for (const payment of (book.payments || []) as AmsRecord<"payments">[]) {
    const { date, invoiceId, kind } = payment.data;
    const invoice = invoices.get(invoiceId);
    if (invoice && date > through && paymentParty(kind) === "client")
      add(`invoices/${invoiceId}`, settledBy(payment, invoice));
  }
  return later;
}
/** The transaction as it stood at the end of a day. */
function asOf<T extends Commission | Invoice>(
  source: T,
  later: Map<string, number>,
  through: string,
): T {
  const cents = later.get(`${source.kind}/${source.id}`) ?? 0;
  if (source.kind === "commissions") {
    if (!cents) return source;
    const data = source.data as Commission["data"];
    return {
      ...source,
      data: { ...data, receivedCents: data.receivedCents - cents },
    };
  }
  const data = source.data as Invoice["data"];
  const posted = data.postingDate ?? data.issueDate;
  if (!cents && posted <= through) return source;
  return {
    ...source,
    data: {
      ...data,
      paidCents: data.paidCents - cents,
      ...(posted > through && { status: "draft" as const }),
    },
  };
}
/** The part of what was owed then that is still owed now. */
const stillOwed = (then: number, now: number) =>
  Math.sign(then) === Math.sign(now)
    ? Math.sign(now) * Math.min(Math.abs(then), Math.abs(now))
    : 0;

const describe = (source: Commission | Invoice) => {
  if (source.kind === "commissions")
    return human((source as Commission).data.transaction);
  const { type, number } = (source as Invoice).data;
  return `${type === "return" ? "Return" : "Invoice"} ${number}`;
};
/** What every producer is owed for money received up to a day, largest first. */
export function producerBalances(
  book: Book,
  members: AmsMember[],
  through: string,
): ProducerBalance[] {
  const settings = accountingOf(book)?.data;
  const policies = new Map(
    ((book.policies || []) as Policy[]).map((policy) => [policy.id, policy]),
  );
  const nameOf = accountNamer(book);
  const later = laterMoney(book, through);
  const balances = new Map<string | null, ProducerBalance>();
  const of = (producerId: string | null) => {
    const known = balances.get(producerId);
    if (known) return known;
    const made: ProducerBalance = {
      producerId,
      name: memberName(members, producerId),
      lines: [],
      owedCents: 0,
      unratedCents: 0,
    };
    balances.set(producerId, made);
    return made;
  };
  for (const source of [
    ...((book.commissions || []) as Commission[]),
    ...((book.invoices || []) as Invoice[]),
  ]) {
    if (source.archivedAt) continue;
    const policy = policies.get(source.data.policyId);
    const now = producerShare(source, policy, settings);
    const then = producerShare(asOf(source, later, through), policy, settings);
    if (!now.shareBps && !now.fixed && then.commissionCents)
      of(now.producerId).unratedCents += then.commissionCents;
    const amountCents = stillOwed(then.owedCents, now.owedCents);
    if (!amountCents) continue;
    const balance = of(now.producerId);
    balance.owedCents += amountCents;
    balance.lines.push({
      source,
      policy,
      account: nameOf(source.data.accountId) ?? "Unknown account",
      what: describe(source),
      commissionCents: then.commissionCents,
      shareBps: now.shareBps,
      amountCents,
    });
  }
  for (const balance of balances.values())
    balance.lines.sort(
      (a, b) =>
        a.account.localeCompare(b.account) ||
        (a.policy?.data.number ?? "").localeCompare(b.policy?.data.number ?? ""),
    );
  return [...balances.values()].sort(
    (a, b) =>
      Number(!a.producerId) - Number(!b.producerId) ||
      b.owedCents - a.owedCents ||
      a.name.localeCompare(b.name),
  );
}
export interface PaySet {
  lines: PayLine[];
  total: number;
}
/**
 * The statements a long list takes. What is taken back goes where there is most to take
 * it from, so that every statement comes to something.
 */
export function paySets(lines: PayLine[]): PaySet[] {
  const sets: PaySet[] = Array.from(
    { length: Math.ceil(lines.length / PRODUCER_LINES) },
    () => ({ lines: [], total: 0 }),
  );
  for (const line of [...lines].sort((a, b) => b.amountCents - a.amountCents)) {
    const way = Math.sign(line.amountCents);
    const set = sets
      .filter((one) => one.lines.length < PRODUCER_LINES)
      .reduce((best, next) =>
        way * next.total < way * best.total ? next : best,
      );
    set.lines.push(line);
    set.total += line.amountCents;
  }
  // Each reads in the order it was reviewed.
  const place = new Map(lines.map((line, index) => [line, index]));
  for (const set of sets)
    set.lines.sort((a, b) => place.get(a)! - place.get(b)!);
  return sets;
}
/** The month a statement is for and whose it is, unless that number is taken. */
export function statementNumber(book: Book, name: string, through: string) {
  const taken = new Set(
    statementsOf(book).map(({ data }) => data.number.toLowerCase()),
  );
  const base = `${through.slice(0, 7)} ${name}`.slice(0, 480);
  for (let count = 1; ; count += 1) {
    const number = count === 1 ? base : `${base} ${count}`;
    if (!taken.has(number.toLowerCase())) return number;
  }
}
export const percent = (bps: number) => `${bps / 100}%`;
/** The rate for a term that starts on a day, in words. */
export function rateText(
  settings: AmsData<"accounting"> | undefined,
  producerId: string | null,
  day: string,
) {
  const rate = producerRate(settings, producerId, day);
  return rate
    ? `${percent(rate.newShareBps)} new · ${percent(rate.renewalShareBps)} renewal`
    : "";
}

const dollars = (cents: number) => cents / 100;
const lineHeaders = [
  "Account",
  "Policy",
  "Transaction",
  "Commission received",
  "Producer share",
  "Amount",
];
/** A statement as rows for a spreadsheet, as it was approved. */
export function statementCsv(book: Book, { data }: ProducerStatement) {
  const nameOf = accountNamer(book);
  return [
    ["Producer", data.producerName],
    ["Statement", data.number],
    ["Money received through", data.through],
    ["Status", data.status],
    [],
    lineHeaders,
    ...data.lines.map((line) => {
      const [policy, what] = lineParts(line.description);
      return [
        nameOf(line.accountId) ?? "Unknown account",
        policy,
        what,
        dollars(line.commissionCents),
        percent(line.shareBps),
        dollars(line.amountCents),
      ];
    }),
    ["Total", "", "", "", "", dollars(data.totalCents)],
  ];
}
/** "Policy number · what it was", as the server names a line. */
export function lineParts(description: string): [string, string] {
  const at = description.lastIndexOf(" · ");
  return at < 0
    ? [description, ""]
    : [description.slice(0, at), description.slice(at + 3)];
}
/** Lines not on a statement yet, for a spreadsheet. */
export function balanceCsv(balance: ProducerBalance, through: string) {
  return [
    ["Producer", balance.name],
    ["Money received through", through],
    [],
    lineHeaders,
    ...balance.lines.map((line) => [
      line.account,
      line.policy?.data.number ?? "Unknown policy",
      line.what,
      dollars(line.commissionCents),
      percent(line.shareBps),
      dollars(line.amountCents),
    ]),
    ["Total", "", "", "", "", dollars(balance.owedCents)],
  ];
}
/** Totals by producer since the beginning, for Reports. */
export function producerTotals(book: Book, members: AmsMember[]) {
  const settings = accountingOf(book)?.data;
  const policies = new Map(
    ((book.policies || []) as Policy[]).map((policy) => [policy.id, policy]),
  );
  const totals = new Map<
    string | null,
    { name: string; commission: number; share: number; owed: number }
  >();
  for (const source of [
    ...((book.commissions || []) as Commission[]),
    ...((book.invoices || []) as Invoice[]),
  ]) {
    if (source.archivedAt) continue;
    const share = producerShare(
      source,
      policies.get(source.data.policyId),
      settings,
    );
    if (!share.commissionCents && !share.owedCents) continue;
    const row = totals.get(share.producerId) ?? {
      name: memberName(members, share.producerId),
      commission: 0,
      share: 0,
      owed: 0,
    };
    row.commission += share.commissionCents;
    row.share += share.earnedCents;
    row.owed += share.owedCents;
    totals.set(share.producerId, row);
  }
  return [...totals].sort(
    ([a, one], [b, two]) =>
      Number(!a) - Number(!b) || two.commission - one.commission,
  );
}
