import {
  AmsDate,
  amsPolicyStatusAt,
  brokerPlanOrder,
  brokerWorkflowTitle,
} from "@openams/contracts";
import { dateLabel, findAccount, type AmsRecord, type Book } from "./model";
import type { Plan, Row } from "./renewal-dashboard-model";
import type { Policy } from "./renewal-model";

// A renewal can include several carriers and the terms of consolidated accounts.
// Never assume one letter applies to all of them.
export function brokerPolicies(row: Row, planAccountId = row.account.id) {
  const plans = new Set(row.sheets.map((s) => s.data.accountId));
  const { account } = row;
  return row.policies.filter(
    ({ archivedAt, data: p }) =>
      !archivedAt &&
      (p.accountId === row.account.id ||
        row.account.data.consolidatedAccountIds.includes(p.accountId)) &&
      p.expirationDate === row.date &&
      (brokerPlanOrder(
        p.accountId,
        account.id,
        account.data.consolidatedAccountIds,
      ).find((id) => plans.has(id)) ?? account.id) === planAccountId,
  );
}

export function canPrepare(policy: Policy, day: string) {
  const p = policy.data;
  return (
    p.expirationDate > day &&
    (p.status === "active" || p.status === "draft") &&
    amsPolicyStatusAt(p, day) !== "cancelled"
  );
}

// Records come back in storage order, not workflow order.
export function brokerFollowUp(book: Book, policyId: string) {
  let first: AmsRecord<"tasks"> | undefined;
  for (const task of (book.tasks || []) as AmsRecord<"tasks">[]) {
    const { workflow, status, policyId: term } = task.data;
    if (
      task.archivedAt ||
      term !== policyId ||
      status === "done" ||
      workflow?.title !== brokerWorkflowTitle
    )
      continue;
    if (!first?.data.workflow || workflow.step < first.data.workflow.step)
      first = task;
  }
  return first;
}

export function setLetterStatus(
  plan: Plan,
  policyId: string,
  status: Plan["brokerStatus"],
) {
  const others = (plan.brokerLetters || []).filter(
    (letter) => letter.policyId !== policyId,
  );
  if (status !== "unknown") others.push({ policyId, status });
  return others;
}

export function insuredName(account?: AmsRecord<"accounts">) {
  return account?.data.legalName || account?.data.name || "";
}

export function letterFields(
  book: Book,
  policy: Policy,
  agency: string,
  day: string,
) {
  return {
    insured: insuredName(findAccount(book, policy.data.accountId)),
    agency,
    issued: day,
    effective: "",
    request:
      "Please recognize the agency named above as our broker of record for the policy listed in this letter. Please confirm the effective date in writing.",
    signer: "",
  };
}
export type LetterFields = ReturnType<typeof letterFields>;

export function letterProblem(fields: LetterFields) {
  if (!fields.insured.trim() || !fields.agency.trim() || !fields.request.trim())
    return "Enter the named insured, new broker and request.";
  if (
    !AmsDate.safeParse(fields.issued).success ||
    !AmsDate.safeParse(fields.effective).success
  )
    return "Enter a letter date and a requested effective date.";
  return "";
}

// A renewal appointment can reasonably start at the expiration boundary.
export function outsideTerm(policy: Policy, date: string) {
  return (
    AmsDate.safeParse(date).success &&
    (date < policy.data.effectiveDate || date > policy.data.expirationDate)
  );
}

// Only these fields go into the letter. Do not include notes, contact lists,
// premium, commissions, the current broker or the sheet's internal status.
export function letterView({ data }: Policy, fields: LetterFields) {
  return {
    issued: dateLabel(fields.issued),
    rows: [
      ["Carrier", data.carrier],
      ["Named insured", fields.insured.trim()],
      ["Policy number", data.number],
      ["Coverage", data.line],
      [
        "Policy term",
        dateLabel(data.effectiveDate) + " – " + dateLabel(data.expirationDate),
      ],
      ["New broker", fields.agency.trim()],
      [
        "Requested effective date",
        fields.effective ? dateLabel(fields.effective) : "",
      ],
    ],
    request: fields.request.trim(),
    signer: fields.signer.trim(),
  };
}

export type BrokerLetter = ReturnType<typeof letterView>;

export function letterFilename(policy: Policy, issued: string) {
  const number = policy.data.number
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .slice(0, 64);
  return "BOR-" + number + "-" + issued + ".pdf";
}
