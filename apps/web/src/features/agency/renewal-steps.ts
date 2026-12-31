import {
  amsCanWrite,
  amsPolicyStatusAt,
  copiesRenewalStep,
  isRenewalClosed,
  isRenewalOf,
  isRenewed,
  type AmsMember,
} from "@openams/contracts";
import type { AmsRecord, Book } from "./model";
import { canonicalAccountId } from "./account-identity-model";

type Policy = AmsRecord<"policies">;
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

/** A term that still needs a renewal: a draft, or one that nobody has renewed,
 * cancelled or chosen not to renew. */
export const needsRenewal = (term: Policy, onFile: Policy[], day: string) =>
  term.data.status === "draft" ||
  (!["cancelled", "nonrenewed"].includes(term.data.status) &&
    amsPolicyStatusAt(term.data, day) !== "cancelled" &&
    !isRenewed(term, onFile));

/** One thing a sheet still owes: its next step, or a market to follow up with. */
export type SheetWork = {
  record: Sheet;
  /** A sheet can owe several at once. */
  key: string;
  title: string;
  detail: string;
  due: string;
  ownerId: string | null;
};

/** Everything unfinished on renewal sheets. Older sheets could carry a snapshot
 * of a case: show distinct work, never two copies of the same action. Also works
 * on an already scoped account book. */
export function sheetWork(book: Book, day: string): SheetWork[] {
  const sheets = ((book.renewalsheets || []) as Sheet[]).filter(
    (s) => !s.archivedAt,
  );
  if (!sheets.length) return [];
  const policies = (book.policies || []) as Policy[];
  const terms = new Map(policies.map((p) => [p.id, p]));
  const joined = new Map(
    [...(book.archivedAccounts || []), ...(book.accounts || [])].map((a) => [
      a.id,
      (a as AmsRecord<"accounts">).data.consolidation?.targetId || a.id,
    ]),
  );
  const root = (id: string) => (book.accounts ? joined.get(id) || id : "");
  const key = (id: string, date: string) => root(id) + "/" + date;
  // An archived account leaves Renewals, so nothing is owed on its sheets.
  const live =
    book.accounts &&
    new Set(
      (book.accounts as AmsRecord<"accounts">[])
        .filter((a) => !a.archivedAt && a.data.status !== "archived")
        .map((a) => a.id),
    );
  const open = new Map<string, Renewal[]>();
  const closed = new Set<string>();
  const covered = new Set<string>();
  const working = new Set<string>();
  for (const r of (book.renewals || []) as Renewal[]) {
    if (r.archivedAt) continue;
    for (const id of r.data.policyIds) {
      const term = terms.get(id);
      const k = key(
        r.data.accountId,
        term?.data.expirationDate || r.data.expirationDate,
      );
      if (!isRenewalClosed(r.data.stage)) {
        working.add(id);
        open.set(k, [...(open.get(k) || []), r]);
        // One closed over a wrong date says nothing about the corrected one.
      } else if (!term || isRenewalOf(r, term)) {
        covered.add(id);
        closed.add(k);
      }
    }
  }
  const onFile = new Map<string, Policy[]>();
  for (const p of policies) {
    if (p.archivedAt) continue;
    const id = root(p.data.accountId);
    const list = onFile.get(id);
    if (list) list.push(p);
    else onFile.set(id, [p]);
  }
  // Nobody is left to chase once every policy on a date is closed, cancelled, renewed or
  // nonrenewed. Until that date an open renewal outlasts a next term that is already
  // issued: the agency may still be shopping it. A date with nothing on file, such as one
  // a policy was corrected from, stays open.
  function finished({ accountId, expirationDate }: Sheet["data"]) {
    const k = key(accountId, expirationDate);
    const own = onFile.get(root(accountId)) || [];
    const left = own.filter(
      (p) =>
        p.data.expirationDate === expirationDate &&
        (working.has(p.id) || !covered.has(p.id)),
    );
    if (!left.length) return closed.has(k);
    const shopping = open.has(k) && day < expirationDate;
    return left.every((p) => {
      const status = amsPolicyStatusAt(p.data, day);
      return (
        status === "cancelled" ||
        status === "nonrenewed" ||
        (!shopping && !needsRenewal(p, own, day))
      );
    });
  }
  return sheets.flatMap((record): SheetWork[] => {
    const d = record.data;
    if (live && !live.has(root(d.accountId))) return [];
    const cases = open.get(key(d.accountId, d.expirationDate)) || [];
    const work: SheetWork[] = [];
    if (d.nextAction && !d.stepDone && !cases.some((r) => sameStep(record, r)))
      work.push({
        record,
        key: record.id,
        title: d.nextAction,
        detail: "Renewal sheet",
        due: d.dueDate || d.expirationDate,
        ownerId: d.ownerId,
      });
    const chase = d.markets.filter((m) => m.status !== "declined");
    // Once the sheet's own step is done, its page shows the open renewal's owner.
    const caseOwner = cases.find((r) => r.data.ownerId)?.data.ownerId;
    const ownerId =
      (d.stepDone ? caseOwner || d.ownerId : d.ownerId || caseOwner) || null;
    if (chase.some((m) => m.followUpDate) && !finished(d))
      chase.forEach((m, index) => {
        if (!m.followUpDate) return;
        work.push({
          record,
          key: record.id + "/" + index,
          title: "Follow up with " + m.carrier,
          detail: ["Renewal sheet", m.followUp].filter(Boolean).join(" · "),
          due: m.followUpDate,
          ownerId,
        });
      });
    return work;
  });
}

/**
 * Who chases the carriers: a renewal's owner, or the producer of any other opportunity.
 * The producer also does when the owner has left or can't record it.
 */
export function carrierOwners(book: Book, members: readonly AmsMember[]) {
  const able = new Set<string | null>(
    members
      .filter((m) => m.active && amsCanWrite(m.role, "opportunities"))
      .map((m) => m.id),
  );
  const renewals = new Map(
    ((book.renewals || []) as Renewal[])
      .filter((r) => able.has(r.data.ownerId))
      .map((r) => [r.id, r.data.ownerId]),
  );
  return ({ renewal, producerId }: AmsRecord<"opportunities">["data"]) =>
    (renewal && renewals.get(renewal.caseId)) || producerId;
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
