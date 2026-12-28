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
/** The recovered draft and its revision still belong to this exact sheet.
 * A closed or archived case is no longer an option in the action picker. */
export function recoveryTarget(renewal?: Renewal, sheet?: Sheet) {
  return renewal && !renewal.archivedAt && !isRenewalClosed(renewal.data.stage)
    ? renewal.id
    : sheet?.id;
}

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

// Broker letters have stable policy IDs. A missing entry means the status was
// cleared. Only a competing change to the same ID should require a choice.
type Letters = Sheet["data"]["brokerLetters"];
function mergeLetters(original: Letters, draft: Letters, current: Letters) {
  const index = (rows: Letters) =>
    new Map(rows?.map((r) => [r.policyId, r.status]));
  const start = index(original),
    ours = index(draft),
    saved = index(current);
  const result = new Map(saved),
    useSaved = new Map(saved);
  const changed: string[] = [],
    conflicts: string[] = [];
  for (const id of new Set([
    ...start.keys(),
    ...ours.keys(),
    ...saved.keys(),
  ])) {
    const before = start.get(id),
      mine = ours.get(id),
      theirs = saved.get(id);
    if (before !== theirs) changed.push(id);
    if (mine === before || mine === theirs) continue;
    if (mine) result.set(id, mine);
    else result.delete(id);
    if (before !== theirs) conflicts.push(id);
    else if (mine) useSaved.set(id, mine);
    else useSaved.delete(id);
  }
  const rows = (map: typeof result) =>
    Array.from(map, ([policyId, status]) => ({ policyId, status }));
  return { result: rows(result), useSaved: rows(useSaved), changed, conflicts };
}

/** Reapply only fields changed in this editor. Checklist and market rows
 * have no stable IDs, so each of those lists remains a single field. */
const actionKeys = ["nextAction", "ownerId", "dueDate", "stepDone"] as const;

export function compareEdits<
  T extends Pick<Sheet["data"], (typeof actionKeys)[number]> & {
    brokerLetters?: Letters;
  },
>(original: T, draft: T, current: T) {
  const result = { ...current };
  const useSaved = { ...current };
  const changed: (keyof T)[] = [];
  const conflicts: (keyof T)[] = [];
  // Completion is about a particular action, owner and due date. Never carry
  // a completion over to a replacement action, even when the text differs.
  const changedStep = (step: T) =>
    actionKeys.some((key) => original[key] !== step[key]);
  const stepConflict =
    changedStep(current) &&
    changedStep(draft) &&
    actionKeys.some((key) => current[key] !== draft[key]);
  const stepKeys: readonly (keyof T)[] = actionKeys;
  const letters = mergeLetters(
    original.brokerLetters,
    draft.brokerLetters,
    current.brokerLetters,
  );
  for (const key of new Set([
    ...Object.keys(draft),
    ...Object.keys(current),
  ]) as Set<keyof T>) {
    if (key === "brokerLetters") {
      if (letters.changed.length) changed.push(key);
      if (letters.conflicts.length) conflicts.push(key);
      result.brokerLetters = letters.result;
      useSaved.brokerLetters = letters.useSaved;
      continue;
    }
    if (!Object.hasOwn(draft, key)) continue;
    if (stepConflict && stepKeys.includes(key)) {
      result[key] = draft[key];
      if (draft[key] !== current[key]) {
        changed.push(key);
        conflicts.push(key);
      }
      continue;
    }
    const start = JSON.stringify(original[key]);
    const saved = JSON.stringify(current[key]);
    const ours = JSON.stringify(draft[key]);
    if (start !== saved) changed.push(key);
    if (start === ours) continue;
    if (start !== saved && saved !== ours) conflicts.push(key);
    else useSaved[key] = draft[key];
    result[key] = draft[key];
  }
  return { result, useSaved, changed, conflicts, stepConflict, letters };
}
