import { amsCanWrite, type AmsRole } from "@openams/contracts";
import { sourceClients } from "./import-clients";
import { canonicalIds } from "./account-identity-model";
import {
  dateLabel,
  human,
  type AgencySession,
  type AmsCommand,
  type AmsRecord,
  type Book,
} from "./model";
import {
  migrationKinds,
  type MigrationFile,
  type MigrationKind,
} from "./migration-files";

export const canReviewMigration = (role: AmsRole) =>
  role === "admin" || role === "manager";
type Fields = Record<string, unknown>;
type Account = AmsRecord<"accounts">;
type Policy = AmsRecord<"policies">;
type Outcome =
  | "Matched"
  | "Different"
  | "Missing"
  | "Ambiguous"
  | "Outside files";
export interface MigrationRow {
  kind: MigrationKind;
  file: string;
  line?: number;
  identity: string;
  /** What a person knows it by. */
  title: string;
  record?: AmsRecord;
  outcome: Outcome;
  checks: string[];
  sourcePremium?: number;
  savedPremium?: number;
  client?: { source: string; externalId: string; name?: string; byName: boolean };
}
function group<T>(items: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const list = groups.get(id) ?? [];
    list.push(item);
    groups.set(id, list);
  }
  return groups;
}
const lower = (s: unknown) => String(s ?? "").toLowerCase();
const term = (
  account: unknown,
  carrier: unknown,
  number: unknown,
  date: unknown,
) => JSON.stringify([account, lower(carrier), lower(number), date]);
const docKey = (account: unknown, name: unknown, policy: string) =>
  JSON.stringify([account, name, policy]);
/** A row's or record's own name, number or day, and the client it belongs to. */
const titled = (d: Fields, client?: string) =>
  [
    d.name ?? d.title ?? d.number ?? (d.occurredAt && dateLabel(String(d.occurredAt).slice(0, 10))),
    client,
  ]
    .filter(Boolean)
    .join(" · ");
/** What makes two source rows the same record. */
export function sourceKey(kind: MigrationKind, d: Fields) {
  if (kind === "policies")
    return term(d.accountExternalId, d.carrier, d.number, d.effectiveDate);
  if (kind === "owners") return String(d.accountExternalId);
  if (kind === "documents")
    return docKey(
      d.accountExternalId,
      d.name,
      d.policyNumber
        ? term(
            d.accountExternalId,
            d.policyCarrier,
            d.policyNumber,
            d.policyEffectiveDate,
          )
        : "",
    );
  return String(d.externalId);
}
function equalField(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return Object.entries(a).every(
    ([k, v]) => Object.hasOwn(b, k) && equalField(v, (b as Fields)[k]),
  );
}

// Compare only the mapped fields. IDs, dates of assignment and other work done
// after import remain agency-owned. Never put cell contents into diagnostics.
function differences(
  kind: MigrationKind,
  raw: Fields,
  record: AmsRecord,
  expectedPolicy?: string,
) {
  const data = record.data as Fields;
  const {
    accountExternalId,
    matchedAccountName,
    suppliedAccountId,
    generatedFromName,
    policyNumber,
    policyCarrier,
    policyEffectiveDate,
    externalId,
    sourceCreatedAt,
    sourceAuthor,
    // Owner emails are checked against the team, not against a saved field.
    serviceOwnerEmail: _serviceOwner,
    producerEmail: _producer,
    ...fields
  } = raw;
  if (kind === "owners") return [];
  if (kind === "tasks" || kind === "notes")
    fields.policyId = expectedPolicy ?? null;
  if (kind !== "accounts" && kind !== "policies" && kind !== "documents") {
    const prior = data.importOrigin as Fields;
    if (
      prior.sourceAuthor !== sourceAuthor ||
      prior.sourceCreatedAt !== sourceCreatedAt
    )
      fields.importOrigin = { sourceAuthor, sourceCreatedAt };
  }
  return Object.entries(fields).flatMap(([key, value]) => {
    if (kind === "policies" && (key === "number" || key === "carrier"))
      return [];
    if (
      equalField(value, data[key]) &&
      (key !== "values" || equalField(data[key], value))
    )
      return [];
    const label: Record<string, string> = {
      values: "Exposure values",
      policyId: "Policy link",
      importOrigin: "Attribution",
      premiumCents: "Base premium",
      feeCents: "Fee",
      taxCents: "Tax",
      commissionBps: "Commission rate",
      sha256: "SHA-256",
      bytes: "Byte count",
    };
    return [label[key] ?? human(key)];
  });
}

export function reconcileMigration(
  book: Book,
  session: AgencySession,
  source: string,
  files: MigrationFile[],
  scope: "source" | "batch" = "source",
) {
  const name = lower(source.trim());
  if (!name || !canReviewMigration(session.actor.role) || !files.length)
    return null;
  const accounts = (
    [...(book.accounts ?? []), ...(book.archivedAccounts ?? [])] as Account[]
  ).filter((a) => lower(a.data.source) === name && a.data.externalId);
  const byAccount = group(accounts, (a) => a.data.externalId);
  let clients: ReturnType<typeof sourceClients> | undefined;
  const external = new Map(accounts.map((a) => [a.id, a.data.externalId]));
  const clientNames = new Map(accounts.map((a) => [a.id, a.data.name]));
  const policies = ((book.policies ?? []) as Policy[]).filter((p) =>
    external.has(p.data.accountId),
  );
  const keyOfPolicy = (p: Policy) =>
    term(
      external.get(p.data.accountId),
      p.data.carrier,
      p.data.number,
      p.data.effectiveDate,
    );
  const policyKeys = new Map(policies.map((p) => [p.id, keyOfPolicy(p)]));
  const byPolicy = group(policies, keyOfPolicy);
  // A draft on another retained ID may be outside this source or batch.
  const canonical = canonicalIds(book);
  const clientTerm = ({ data: p }: Policy) =>
    term(canonical(p.accountId), p.carrier, p.number, p.effectiveDate);
  const byClientTerm = group(
    ((book.policies ?? []) as Policy[]).filter((p) => !p.archivedAt), clientTerm,
  );
  const members = new Map(session.members.map((m) => [m.id, m]));
  const rows: MigrationRow[] = [];
  const totals = [];
  let savedPremium = 0;
  for (const kind of migrationKinds) {
    const batches = files.filter((f) => f.kind === kind);
    if (!batches.length) continue;
    const saved: { key: string; record: AmsRecord; identity: string }[] = [];
    if (kind === "accounts" || kind === "owners") {
      for (const a of accounts)
        saved.push({
          key: a.data.externalId,
          record: a,
          identity: a.data.externalId,
        });
    } else if (kind === "policies") {
      for (const p of policies)
        saved.push({ key: keyOfPolicy(p), record: p, identity: p.data.number });
    } else if (kind === "documents") {
      for (const r of (book.documents ?? []) as AmsRecord<"documents">[]) {
        const d = r.data;
        if (!external.has(d.accountId)) continue;
        const policy = d.policyId
          ? (policyKeys.get(d.policyId) ?? "unresolved")
          : "";
        saved.push({
          key: docKey(external.get(d.accountId), d.name, policy),
          record: r,
          identity: d.name,
        });
      }
    } else {
      for (const record of (book[kind] ?? []) as AmsRecord<
        "tasks" | "notes" | "contacts" | "exposures"
      >[]) {
        const origin = record.data.importOrigin;
        if (origin && lower(origin.source) === name)
          saved.push({
            key: origin.externalId,
            record,
            identity: origin.externalId,
          });
      }
    }
    const byKey = group(saved, (r) => r.key);
    const input = batches.flatMap((f) =>
      f.rows.map((raw, i) => ({
        raw,
        line: f.lines?.[i] ?? i + 2,
        file: f.name,
        key: sourceKey(kind, raw),
      })),
    );
    const expected = group(input, (r) => r.key);
    let matched = 0;
    for (const { raw, line, file, key } of input) {
      const id = String(
        kind === "accounts" ? raw.externalId : raw.accountExternalId,
      );
      const candidates = byKey.get(key) ?? [];
      const account = byAccount.get(id) ?? [];
      const checks: string[] = [];
      const duplicate = expected.get(key)!.length > 1;
      const record =
        candidates.length === 1 && !duplicate
          ? candidates[0].record
          : undefined;
      const linked = raw.policyNumber
        ? (byPolicy.get(
            term(
              id,
              raw.policyCarrier,
              raw.policyNumber,
              raw.policyEffectiveDate,
            ),
          ) ?? [])
        : undefined;
      if (!id || !key) checks.push("Missing source ID");
      if (duplicate) checks.push("Duplicate source identity");
      if (candidates.length > 1) checks.push("Multiple saved records");
      if (account.length > 1) checks.push("Multiple accounts for this ID");
      if (!account.length) checks.push("Missing account");
      else if (account[0].archivedAt) checks.push("Archived account");
      else if (typeof raw.matchedAccountName === "string") {
        clients ??= sourceClients(book, source);
        const name = raw.matchedAccountName;
        if (clients.archived(id)) checks.push("Archived account");
        if (
          clients.otherwise(id, name) ||
          (!raw.suppliedAccountId && (clients.anyone(name).length !== 1 || clients.formerly(name).length))
        )
          checks.push("Client name");
      }
      if (linked && linked.length !== 1)
        checks.push(
          linked.length ? "Ambiguous policy link" : "Missing policy link",
        );
      if (
        [1, 2].includes(
          [raw.policyNumber, raw.policyCarrier, raw.policyEffectiveDate].filter(
            Boolean,
          ).length,
        )
      )
        checks.push("Incomplete policy link");
      if (record) {
        if (record.kind === "policies" && (byClientTerm.get(clientTerm(record as Policy))?.length ?? 0) > 1)
          checks.push("Duplicate term on joined accounts");
        if (
          "accountId" in record.data &&
          record.data.accountId !== account[0]?.id
        )
          checks.push("Account link");
        checks.push(...differences(kind, raw, record, linked?.[0]?.id));
      } else if (!candidates.length) checks.push("No saved record");
      const outcome =
        duplicate ||
        candidates.length > 1 ||
        account.length > 1 ||
        (linked && linked.length > 1)
          ? "Ambiguous"
          : !record
            ? "Missing"
            : checks.length
              ? "Different"
              : "Matched";

      const identity = String(raw.externalId ?? raw.number ?? raw.name ?? id);
      const row: MigrationRow = {
        kind,
        file,
        line,
        identity,
        title:
          titled(raw, kind === "accounts" ? undefined : account[0]?.data.name) ||
          identity,
        record,
        outcome,
        checks,
      };
      if (kind === "policies") {
        // Keep the original match with the reviewed set, including on retry.
        row.client = {
          source, externalId: id,
          name: typeof raw.matchedAccountName === "string" ? raw.matchedAccountName : undefined,
          byName: !!raw.matchedAccountName && !raw.suppliedAccountId,
        };
        row.sourcePremium = Number(raw.premiumCents);
        if (record) row.savedPremium = (record as Policy).data.premiumCents;
      }
      if (record?.kind === "accounts") {
        const d = (record as Account).data;
        const owner = members.get(d.serviceOwnerId ?? "");
        const producer = members.get(d.producerId ?? "");
        if (!owner?.active || !amsCanWrite(owner.role, "accounts"))
          checks.push("Needs active service owner");
        else if (
          (kind === "owners" && lower(owner.email) !== raw.serviceOwner) ||
          (raw.serviceOwnerEmail &&
            lower(owner.email) !== lower(raw.serviceOwnerEmail))
        )
          checks.push("Service owner differs");
        if (
          (d.producerId || raw.producer) &&
          (!producer?.active || !amsCanWrite(producer.role, "accounts"))
        )
          checks.push("Needs active producer");
        else if (
          (raw.producer && lower(producer?.email) !== raw.producer) ||
          (raw.producerEmail &&
            lower(producer?.email) !== lower(raw.producerEmail))
        )
          checks.push("Producer differs");
      }
      if (
        record?.kind === "policies" &&
        raw.producerEmail &&
        lower(members.get((record as Policy).data.producerId ?? "")?.email) !==
          lower(raw.producerEmail)
      )
        checks.push("Producer differs");
      if (record?.kind === "tasks") {
        const task = (record as AmsRecord<"tasks">).data;
        const owner = members.get(task.ownerId ?? "");
        if (
          task.status !== "done" &&
          (!owner?.active || !amsCanWrite(owner.role, "tasks"))
        )
          checks.push("Needs active task owner");
      }
      if (
        record?.kind === "policies" &&
        (record as Policy).data.status === "draft"
      )
        checks.push("Review draft term");
      if (kind === "owners" && checks.length && row.outcome === "Matched")
        row.outcome = "Different";
      if (row.outcome === "Matched") matched++;
      rows.push(row);
    }
    const included =
      scope === "batch" ? saved.filter((s) => expected.has(s.key)) : saved;
    if (kind === "policies")
      savedPremium = included.reduce(
        (n, s) => n + (s.record as Policy).data.premiumCents,
        0,
      );
    const outside =
      scope === "batch" ? [] : saved.filter((s) => !expected.has(s.key));
    for (const { record, identity } of outside)
      rows.push({
        kind,
        identity,
        title:
          titled(
            record.data as Fields,
            clientNames.get((record.data as { accountId?: string }).accountId ?? ""),
          ) || identity,
        record,
        file: "",
        outcome: "Outside files",
        checks: ["Saved identity outside selected files"],
        savedPremium:
          kind === "policies"
            ? (record as Policy).data.premiumCents
            : undefined,
      });
    totals.push({
      kind,
      source: input.length,
      saved: included.length,
      matched,
      outside: outside.length,
    });
  }
  const terms = rows.filter((r) => r.kind === "policies");
  return {
    rows,
    totals,
    premium: terms.length
      ? {
          source: terms.reduce((n, r) => n + (r.sourcePremium ?? 0), 0),
          saved: savedPremium,
        }
      : null,
  };
}

/** The most draft terms one acceptance saves. Each set is saved whole or not at all. */
export const ACCEPT_SET = 50;
/**
 * Draft terms that can be accepted together: the saved term agrees with its
 * source row in every mapped field and raises no other check. A term that
 * differs, sits outside the files or has an owner question is left for a
 * person to open.
 */
export function acceptableDrafts(rows: MigrationRow[]) {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    const term = row.record as Policy | undefined;
    if (
      row.kind !== "policies" ||
      row.outcome !== "Matched" ||
      term?.kind !== "policies" ||
      term.data.status !== "draft" ||
      !term.data.sourceReference.trim() ||
      row.checks.some((check) => check !== "Review draft term") ||
      seen.has(term.id)
    )
      return [];
    seen.add(term.id);
    return [{ ...term, client: row.client }];
  });
}
/** Draft terms in the comparison that cannot be accepted together. */
export const heldDrafts = (rows: MigrationRow[]) =>
  new Set(
    rows.flatMap((row) =>
      row.record?.kind === "policies" &&
      (row.record as Policy).data.status === "draft"
        ? [row.record.id]
        : [],
    ),
  ).size - acceptableDrafts(rows).length;
export function acceptCommand(
  terms: (Policy & Pick<MigrationRow, "client">)[],
  note: string,
  id: string,
): AmsCommand {
  return {
    id,
    kind: "policies",
    action: "policy.issueMany",
    recordId: terms[0].id,
    expectedVersion: terms[0].version,
    data: { policies: terms.map(({ id, version, client }) => ({ id, version, ...(client && { client }) })) },
    reason: note,
  };
}

export function migrationCsv(source: string, rows: MigrationRow[]) {
  return [
    [
      "Source",
      "Type",
      "File",
      "Row",
      "Identity",
      "Result",
      "Checks",
      "Source premium (cents)",
      "Saved premium (cents)",
      "Saved ID",
      "Revision",
    ],
    ...rows.map((r) => [
      source,
      r.kind,
      r.file,
      r.line,
      r.identity,
      r.outcome,
      r.checks.join(" / "),
      r.sourcePremium,
      r.savedPremium,
      r.record?.id,
      r.record?.revision,
    ]),
  ];
}
