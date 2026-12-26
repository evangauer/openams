import { copiesRenewalStep, isRenewalClosed } from "@openams/contracts";
import type { AmsRecord, Book } from "./model";
import { canonicalAccountId } from "./account-identity-model";

type Renewal = AmsRecord<"renewals">;
type Sheet = AmsRecord<"renewalsheets">;

export const caseStep = ({ data }: Renewal) => ({
  nextAction: data.nextAction,
  ownerId: data.ownerId,
  dueDate: data.followUpDate,
  stepDone: false,
});
export function planPath(book: Book, sheet: Sheet) {
  const { accountId, expirationDate } = sheet.data;
  return `renewals/sheet/${canonicalAccountId(book, accountId)}/${expirationDate}?step=${sheet.id}`;
}
export const emptyStep = {
  nextAction: "",
  ownerId: null,
  dueDate: null,
  stepDone: false,
};

export function sameStep(sheet: Sheet, renewal: Renewal) {
  return copiesRenewalStep(sheet.data, renewal.data);
}

/** Older sheets could carry a snapshot of a case. Show distinct work, never
 * two copies of the same action. Also works on an already scoped account book. */
export function sheetWork(book: Book) {
  const sheets = (book.renewalsheets || []) as Sheet[];
  if (!sheets.length) return [];
  const terms = new Map(
    ((book.policies || []) as AmsRecord<"policies">[]).map((p) => [
      p.id,
      p.data.expirationDate,
    ]),
  );
  const scoped = !book.accounts;
  const byDate = new Map<string, Renewal[]>();
  const key = (id: string, date: string) =>
    (scoped ? "" : canonicalAccountId(book, id)) + "/" + date;
  for (const r of (book.renewals || []) as Renewal[]) {
    if (r.archivedAt || isRenewalClosed(r.data.stage)) continue;
    for (const id of r.data.policyIds) {
      const k = key(r.data.accountId, terms.get(id) || r.data.expirationDate);
      const list = byDate.get(k) || [];
      list.push(r);
      byDate.set(k, list);
    }
  }
  return sheets.filter(
    (s) =>
      !s.archivedAt &&
      !s.data.stepDone &&
      s.data.nextAction &&
      !byDate
        .get(key(s.data.accountId, s.data.expirationDate))
        ?.some((r) => sameStep(s, r)),
  );
}

/** Reapply only fields changed in this editor. Arrays are one field because
 * checklist and market rows have no stable IDs. Never guess which row won. */
export function compareEdits<T extends object>(
  original: T,
  draft: T,
  current: T,
) {
  const result = { ...current };
  const changed: (keyof T)[] = [];
  const conflicts: (keyof T)[] = [];
  for (const key of Object.keys(draft) as (keyof T)[]) {
    const start = JSON.stringify(original[key]);
    const saved = JSON.stringify(current[key]);
    const ours = JSON.stringify(draft[key]);
    if (start !== saved) changed.push(key);
    if (start === ours) continue;
    if (start !== saved && saved !== ours) conflicts.push(key);
    result[key] = draft[key];
  }
  return { result, changed, conflicts };
}
