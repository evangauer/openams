import {
  caseStep,
  emptyStep,
  needsRenewal,
  sameStep,
} from "./renewal-steps";
import {
  amsPolicyStatusAt,
  opportunityDueDate,
  type AmsData,
} from "@openams/contracts";
import { type Book, type AmsRecord } from "./model";
import { renewalCases, type Policy, type Case } from "./renewal-model";

export type Plan = AmsData<"renewalsheets">;
export type Row = {
  account: AmsRecord<"accounts">;
  date: string;
  days: number;
  opens: string;
  policies: Policy[];
  cases: Case[];
  sheet?: AmsRecord<"renewalsheets">;
  sheets: AmsRecord<"renewalsheets">[];
  prospect: boolean;
  waiting: boolean;
  active: boolean;
};

export function dashboardRows(book: Book, day: string) {
  const accounts = new Map<string, Row["account"]>();
  for (const a of (book.accounts || []) as Row["account"][]) {
    // Only a primary may map IDs. A retained account can follow its primary
    // in storage order and must never overwrite the consolidated mapping.
    if (a.archivedAt || a.data.status === "archived" || a.data.consolidation)
      continue;
    for (const id of [a.id, ...a.data.consolidatedAccountIds])
      accounts.set(id, a);
  }
  const groups = new Map<string, Row>();
  function group(account: Row["account"], date: string): Row {
    const key = account.id + "/" + date;
    let row = groups.get(key);
    if (!row) {
      row = {
        account,
        date,
        days: (Date.parse(date) - Date.parse(day)) / 86400000,
        opens: opportunityDueDate(
          { mode: "expiration", nextExpiration: date, leadDays: 60 },
          "",
        )!,
        policies: [],
        cases: [],
        sheets: [],
        prospect: account.data.status === "prospect",
        waiting: false,
        active: false,
      };
      groups.set(key, row);
    }
    return row;
  }
  // A policy can occur in multiple cases. Count its premium only once.
  const linked = new Set<string>();
  for (const c of renewalCases(book)) {
    const a = accounts.get(c.account.id);
    if (!a) continue;
    for (const line of c.lines) {
      if (line.policy) linked.add(line.id);
      const row = group(
        a,
        line.policy?.data.expirationDate || c.record.data.expirationDate,
      );
      if (!row.cases.includes(c)) row.cases.push(c);
      if (line.policy && !row.policies.includes(line.policy)) {
        row.policies.push(line.policy);
        row.prospect ||= line.policy.data.status === "draft";
      }
      if (!c.closed) {
        row.active = true;
        row.waiting ||= /client|insured/i.test(c.record.data.waitingOn);
      }
    }
  }
  const byAccount = new Map<string, Policy[]>();
  for (const p of (book.policies || []) as Policy[]) {
    const a = accounts.get(p.data.accountId);
    if (!a || p.archivedAt) continue;
    const list = byAccount.get(a.id) || [];
    list.push(p);
    byAccount.set(a.id, list);
  }
  for (const [id, policies] of byAccount) {
    for (const p of policies) {
      if (
        linked.has(p.id) ||
        p.data.status === "cancelled" ||
        amsPolicyStatusAt(p.data, day) === "cancelled"
      )
        continue;
      const row = group(accounts.get(id)!, p.data.expirationDate);
      row.policies.push(p);
      row.prospect ||= p.data.status === "draft";
      row.active ||= needsRenewal(p, policies, day);
    }
  }
  for (const s of (book.renewalsheets || []) as AmsRecord<"renewalsheets">[]) {
    const a = accounts.get(s.data.accountId);
    if (!a || s.archivedAt) continue;
    const row = group(a, s.data.expirationDate);
    row.sheets.push(s);
    if (!row.sheet || s.data.accountId === a.id) row.sheet = s;
    row.active ||= Boolean(s.data.nextAction && !s.data.stepDone);
    row.waiting ||= s.data.items.some(
      (i) => !i.received && i.from === "client",
    );
  }
  return [...groups.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.account.data.name.localeCompare(b.account.data.name),
  );
}

/** The list's tabs. A row can be in several. */
export const tabs: Record<string, (r: Row) => boolean> = {
  All: () => true,
  // Every date inside the 60-day window, whoever it is waiting on.
  "Market now": (r) => r.days >= 0 && r.days <= 60,
  "Waiting on client": (r) => r.waiting,
  "Past renewal date": (r) => r.days < 0,
  Prospects: (r) => r.prospect,
};
export const sheetPath = (r: Row) => `renewals/sheet/${r.account.id}/${r.date}`;
export const countdown = (days: number) =>
  days === 0
    ? "Due today"
    : Math.abs(days) +
      (Math.abs(days) === 1 ? " day" : " days") +
      (days < 0 ? " past" : " left");
export function stepOptions(row: Row) {
  const cases = row.cases.filter((c) => !c.closed).map((c) => c.record);
  const choices = cases.map((record) => ({
    id: record.id,
    label: record.data.title,
    planOnly: false,
    record,
    step: caseStep(record),
    sheet: row.sheet,
  }));
  // Consolidation preserves each original sheet. Give each step its own
  // target, even when two merged accounts had the same expiration date.
  const plans = row.sheets.map((sheet, index) => {
    const copied = cases.some((r) => sameStep(sheet, r));
    const { nextAction, ownerId, dueDate } = sheet.data;
    const planOnly =
      cases.length > 0 && (copied || !(nextAction || ownerId || dueDate));
    return {
      id: sheet.id,
      label:
        row.sheets.length > 1
          ? `Plan ${index + 1} · ${(!copied && nextAction) || sheet.data.broker || sheet.data.markets[0]?.carrier || "Market and checklist details"}`
          : "Separate sheet step",
      planOnly,
      record: undefined,
      sheet,
      step: planOnly ? emptyStep : sheet.data,
    };
  });
  if (!choices.length && !plans.length)
    return [
      {
        id: "",
        label: "Sheet step",
        planOnly: false,
        record: undefined,
        sheet: undefined,
        step: emptyStep,
      },
    ];
  return [
    ...plans.filter((p) => !p.planOnly && !p.step.stepDone),
    ...choices,
    ...plans.filter((p) => p.step.stepDone),
    // The main plan is already accessible on each case. Secondary plans
    // still have editable markets and checklists even without a step.
    ...plans.filter((p) => p.planOnly && p.sheet.id !== row.sheet?.id),
  ];
}

export function nextStep(row: Row) {
  return stepOptions(row)[0].step;
}
export function linkedMarkets(row: Row) {
  return row.cases.flatMap((c) =>
    c.lines.flatMap(({ policy, deal }) =>
      deal && policy?.data.expirationDate === row.date
        ? deal.data.markets.map((market) => ({
            ...market,
            closed: !!deal.data.closedAt,
          }))
        : [],
    ),
  );
}
