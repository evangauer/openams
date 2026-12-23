import {
  amsBasisPoints,
  carrierIndex,
  carrierKey,
  earnedTransfer,
  findCarrier,
  invoiceDue,
  invoiceTotals,
  paymentKind,
  paymentTrust,
  policyBilled,
  trustPositions,
  type AmsData,
  type PaymentParty,
  type TrustPosition,
} from "@openams/contracts";
import { canonicalAccountId } from "./account-identity-model";
import { findAccount, type AmsRecord, type Book } from "./model";

type Invoice = AmsRecord<"invoices">;
type Policy = AmsRecord<"policies">;
/** The most invoices one payment settles. */
export const PAYMENT_PARTS = 50;
/** A term entered longer after it began was probably billed before it came here. */
const BILLED_ELSEWHERE_DAYS = 45;

export const invoicesOf = (book: Book) =>
  ((book.invoices || []) as Invoice[]).filter((invoice) => !invoice.archivedAt);
const policyMap = (book: Book) =>
  new Map(((book.policies || []) as Policy[]).map((p) => [p.id, p]));
const nameOf = (book: Book, accountId: string) =>
  findAccount(book, canonicalAccountId(book, accountId))?.data.name ||
  "Unknown account";

/** Who gets the money for a policy: the MGA it was placed through, or its carrier. */
function payeeOf(book: Book) {
  const directory = carrierIndex(
    (book.carriers || []) as AmsRecord<"carriers">[],
  );
  return (policy?: Policy) => {
    const name = policy?.data.mga?.trim() || policy?.data.carrier || "";
    const known = findCarrier(directory, name);
    return { id: known?.id ?? carrierKey(name), name: known?.data.name ?? name };
  };
}

/** An invoice or return with something left to settle with one party. */
export interface OpenItem {
  invoice: Invoice;
  account: string;
  policy: string;
  carrier: string;
  /** Who it is settled with: an account, a carrier or MGA, or the tax authority. */
  payee: { id: string; name: string };
  /**
   * What is left, in the direction money usually runs: from a client, or to a carrier.
   * Below zero it runs back.
   */
  due: number;
}
export function openItems(
  book: Book,
  party: Exclude<PaymentParty, "operating">,
): OpenItem[] {
  const policies = policyMap(book);
  const payee = payeeOf(book);
  return invoicesOf(book)
    .flatMap((invoice): OpenItem[] => {
      const left = invoiceDue(invoice.data)[party];
      if (!left) return [];
      const policy = policies.get(invoice.data.policyId);
      const accountId =
        canonicalAccountId(book, invoice.data.accountId) ||
        invoice.data.accountId;
      const account = nameOf(book, accountId);
      return [
        {
          invoice,
          account,
          policy: policy?.data.number ?? "Unknown policy",
          carrier: policy?.data.carrier ?? "",
          payee:
            party === "client"
              ? { id: accountId, name: account }
              : party === "carrier"
                ? payee(policy)
                : { id: "tax", name: "Tax authority" },
          due: invoice.data.type === "return" ? -left : left,
        },
      ];
    })
    .sort(
      (a, b) =>
        a.invoice.data.dueDate.localeCompare(b.invoice.data.dueDate) ||
        a.invoice.data.number.localeCompare(b.invoice.data.number),
    );
}
/** Everyone with something open, and what it comes to. */
export function openPayees(items: OpenItem[]) {
  const payees = new Map<
    string,
    { id: string; name: string; due: number; count: number }
  >();
  for (const { payee, due } of items) {
    const row = payees.get(payee.id) ?? { ...payee, due: 0, count: 0 };
    row.due += due;
    row.count += 1;
    payees.set(payee.id, row);
  }
  return [...payees.values()].sort((a, b) => a.name.localeCompare(b.name));
}
/**
 * Applies an amount to open items: everything when it covers their exact net,
 * otherwise the oldest invoices first. Credits are left for the person to choose.
 */
export function applyAmount(items: OpenItem[], cents: number) {
  const applied: Record<string, number> = {};
  if (cents <= 0) return { applied, left: Math.max(0, cents) };
  if (items.reduce((sum, item) => sum + item.due, 0) === cents) {
    for (const item of items) applied[item.invoice.id] = item.due;
    return { applied, left: 0 };
  }
  let left = cents;
  for (const item of items) {
    if (item.due <= 0 || !left) continue;
    const part = Math.min(left, item.due);
    applied[item.invoice.id] = part;
    left -= part;
  }
  return { applied, left };
}
/** The command's parts. A return's own direction is the other way round. */
export const paymentParts = (
  items: OpenItem[],
  applied: Record<string, number>,
) =>
  items
    .filter((item) => applied[item.invoice.id])
    .map(({ invoice }) => ({
      invoiceId: invoice.id,
      version: invoice.version,
      amountCents:
        invoice.data.type === "return"
          ? -applied[invoice.id]
          : applied[invoice.id],
    }));
type Part = ReturnType<typeof paymentParts>[number];

export interface TrustSummary {
  positions: TrustPosition[];
  held: number;
  /** Owed out of trust: to carriers, tax authorities and clients. */
  carrier: number;
  tax: number;
  clients: number;
  /** Not received from clients yet. */
  receivable: number;
  /** Commission and fees earned, and the part that can move to operating now. */
  earned: number;
  available: number;
  /** What can leave once the agency's own money has covered the policies that are short. */
  movable: number;
  /** Policies whose bills were paid with other clients' money. */
  short: TrustPosition[];
}
export function trustSummary(book: Book): TrustSummary {
  const positions = trustPositions(invoicesOf(book));
  const total = (value: (position: TrustPosition) => number) =>
    positions.reduce((sum, position) => sum + value(position), 0);
  const available = total((p) => p.available);
  return {
    positions,
    held: total((p) => p.held),
    carrier: total((p) => p.carrier),
    tax: total((p) => p.tax),
    clients: total((p) => Math.max(0, p.client)),
    receivable: total((p) => Math.max(0, -p.client)),
    earned: total((p) => p.earned),
    available,
    movable: Math.min(
      available,
      Math.max(0, available + total((p) => Math.min(0, p.held))),
    ),
    short: positions
      .filter((p) => p.held < 0)
      .sort((a, b) => a.held - b.held),
  };
}
/**
 * Policies a payment would leave short in trust, and the account's new balance. The
 * money has usually moved already, so this warns and never stands in the way.
 */
export function trustAfter(book: Book, party: PaymentParty, parts: Part[]) {
  const invoices = new Map(invoicesOf(book).map((i) => [i.id, i]));
  const { positions, held } = trustSummary(book);
  const before = new Map(positions.map((p) => [p.policyId, p.held]));
  const after = new Map(before);
  let balance = held;
  for (const part of parts) {
    const invoice = invoices.get(part.invoiceId);
    const kind =
      invoice && paymentKind(party, invoice.data.type, part.amountCents);
    if (!kind) continue;
    const moved = paymentTrust({
      kind,
      amountCents: Math.abs(part.amountCents),
      reversedPaymentId: null,
    });
    balance += moved;
    after.set(
      invoice.data.policyId,
      (after.get(invoice.data.policyId) ?? 0) + moved,
    );
  }
  const policies = policyMap(book);
  return {
    moved: balance - held,
    balance,
    short: [...after]
      .filter(([id, cents]) => cents < 0 && cents < (before.get(id) ?? 0))
      .map(([id, cents]) => ({
        policyId: id,
        policy: policies.get(id)?.data.number ?? "Unknown policy",
        cents: -cents,
      })),
  };
}
/** Earned commission and fees ready to move, as transfers of at most PAYMENT_PARTS invoices. */
export function transferSets(positions: TrustPosition[]) {
  const sets: { positions: TrustPosition[]; parts: Part[]; total: number }[] =
    [];
  for (const position of positions) {
    const { parts, total } = earnedTransfer([position]);
    if (!parts.length) continue;
    const mapped = parts.map(({ invoice, amountCents }) => ({
      invoiceId: invoice.id,
      version: invoice.version,
      amountCents,
    }));
    const last = sets.at(-1);
    if (last && last.parts.length + mapped.length <= PAYMENT_PARTS) {
      last.positions.push(position);
      last.parts.push(...mapped);
      last.total += total;
    } else sets.push({ positions: [position], parts: mapped, total });
  }
  return sets;
}

/** An agency-billed term whose invoices don't add up to its premium. */
export interface ToBill {
  policy: Policy;
  account: string;
  /** invoice: more to bill. return: premium to give back. unknown: cancelled, return premium not entered. */
  need: "invoice" | "return" | "unknown";
  /** Premium still to bill or give back. */
  premiumCents: number;
  /** Premium the term comes to, and what its invoices and returns already cover. */
  billedCents: number;
  invoicedCents: number;
  draft?: Invoice;
}
const daysBetween = (from: string, to: string) =>
  (Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000;
export function toBill(book: Book): ToBill[] {
  const totals = new Map<
    string,
    { premium: number; count: number; draft?: Invoice }
  >();
  for (const invoice of invoicesOf(book)) {
    const { data } = invoice;
    if (data.status === "void") continue;
    const row = totals.get(data.policyId) ?? { premium: 0, count: 0 };
    const { premium } = invoiceTotals(data);
    row.premium += data.type === "return" ? -premium : premium;
    row.count += 1;
    if (data.status === "draft") row.draft = invoice;
    totals.set(data.policyId, row);
  }
  return ((book.policies || []) as Policy[])
    .flatMap((policy): ToBill[] => {
      const { data } = policy;
      if (
        data.billing !== "agency" ||
        data.status === "draft" ||
        policy.archivedAt
      )
        return [];
      const invoiced = totals.get(policy.id);
      if (
        !invoiced &&
        (data.status === "cancelled" ||
          daysBetween(data.effectiveDate, policy.createdAt) >
            BILLED_ELSEWHERE_DAYS)
      )
        return [];
      const billedCents = policyBilled(data);
      const invoicedCents = invoiced?.premium ?? 0;
      const premiumCents = billedCents - invoicedCents;
      const unknown =
        data.status === "cancelled" && data.returnPremiumCents === undefined;
      if (!premiumCents && !unknown) return [];
      return [
        {
          policy,
          account: nameOf(book, data.accountId),
          need: unknown ? "unknown" : premiumCents > 0 ? "invoice" : "return",
          premiumCents: Math.abs(premiumCents),
          billedCents,
          invoicedCents,
          draft: invoiced?.draft,
        },
      ];
    })
    .sort((a, b) =>
      a.policy.data.effectiveDate.localeCompare(b.policy.data.effectiveDate),
    );
}
/** The number after the last one used, in the agency's own style. */
export function nextInvoiceNumber(book: Book) {
  const invoices = [...((book.invoices || []) as Invoice[])].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  const used = new Set(invoices.map((i) => i.data.number.toLowerCase()));
  const last = invoices.find((i) => /\d$/.test(i.data.number))?.data.number;
  const [, start, digits] = /^(.*?)(\d{1,12})$/.exec(last ?? "INV-1000")!;
  for (let next = Number(digits) + 1; ; next += 1) {
    const number = start + String(next).padStart(digits.length, "0");
    if (!used.has(number.toLowerCase())) return number;
  }
}
/** The invoice or return a term still needs, filled in to be checked and saved. */
export function draftFor(
  book: Book,
  { policy, need, premiumCents, invoicedCents }: ToBill,
  day: string,
): Partial<AmsData<"invoices">> {
  const { data } = policy;
  const back = need === "return";
  const first = !invoicedCents && !back;
  const line = (
    type: "premium" | "tax" | "fee",
    description: string,
    amountCents: number,
  ) => (amountCents ? [{ type, description, amountCents }] : []);
  return {
    accountId: canonicalAccountId(book, data.accountId) || data.accountId,
    policyId: policy.id,
    type: back ? "return" : "invoice",
    number: nextInvoiceNumber(book),
    issueDate: day,
    dueDate: day,
    lines: [
      ...line(
        "premium",
        back ? "Return premium" : `${data.line} premium`,
        premiumCents,
      ),
      ...(first
        ? [
            ...line("tax", "Taxes", data.taxCents ?? 0),
            ...line("fee", "Agency fee", data.feeCents ?? 0),
          ]
        : []),
    ],
    commissionCents: amsBasisPoints(premiumCents, data.commissionBps),
  };
}
