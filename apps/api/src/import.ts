import { z } from "zod";
import { accountImportNames, importNameReadings } from "@openams/contracts/import-csv";
import {
  AmsAccountSchema,
  AmsPolicySchema,
  AMS_DATA_SCHEMAS,
  AmsImportOriginSchema,
  amsCanWrite,
  type AmsActor,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import {
  accountKey,
  AmsError,
  digest,
  importKey,
  nameLink,
  numberLink,
  repeatableId,
  type AmsRepository,
} from "./repository.js";
import { AmsService, IMPORT_SET, parseAms } from "./service.js";

/** Leaves room to answer before the web app stops waiting (60 seconds). */
const APPLY_TIME_MS = 40_000;

export const AmsImportSchema = z
  .object({
    source: z.string().trim().min(1).max(80),
    kind: z.enum([
      "accounts",
      "policies",
      "contacts",
      "exposures",
      "notes",
      "tasks",
    ]),
    rows: z.array(z.record(z.string(), z.unknown())).min(1).max(250),
    /** Each row's number in the file it came from, when these are part of a larger one. */
    lines: z.array(z.number().int().min(2).max(1_000_000)).max(250).optional(),
  })
  .strict()
  .refine(
    ({ rows, lines }) =>
      !lines ||
      (lines.length === rows.length &&
        lines.every((line, index) => !index || line > lines[index - 1])),
    { path: ["lines"], message: "Give each row its own number, in order." },
  );
export type AmsImport = z.infer<typeof AmsImportSchema>;
export interface AmsImportRow {
  line: number;
  identity: string;
  status: "ready" | "existing" | "error";
  message: string;
  recordId?: string;
  data?: Record<string, unknown>;
}
export interface AmsImportPlan {
  kind: AmsImport["kind"];
  source: string;
  fingerprint: string;
  rows: AmsImportRow[];
  ready: number;
  existing: number;
  errors: number;
  premiumCents: number;
}
const wanted = (rows: AmsImport["rows"], field: string) => [
  ...new Set(
    rows.flatMap((row) => {
      const value = row[field];
      return typeof value === "string" && value.trim() ? [value.trim()] : [];
    }),
  ),
];
/**
 * What these rows can meet in the agency, found by the keys and links it is saved
 * under. The size of the book makes no difference.
 */
async function saved(
  repository: AmsRepository,
  tenant: string,
  { source, kind, rows }: AmsImport,
) {
  const accounts = new Map<string, AmsRecord<"accounts">>();
  const joined = new Map<string, string>();
  const attributed = new Map<string, AmsRecord>();
  const names = kind === "accounts" ? [] : wanted(rows, "matchedAccountName");
  let directoryEpoch: number | undefined;
  await repository.transact(tenant, async (tx) => {
    accounts.clear();
    joined.clear();
    attributed.clear();
    // Read before the indexed lookup. A new matching account, a rename or a
    // consolidation after this point invalidates the write transaction.
    if (kind !== "accounts") directoryEpoch = await tx.directoryEpoch();
    await Promise.all([
      ...wanted(
        rows,
        kind === "accounts" ? "externalId" : "accountExternalId",
      ).map(async (externalId) => {
        const id = await tx.keyOwner(accountKey({ source, externalId }));
        const account = id ? await tx.get("accounts", id) : null;
        // An account keeps the key of an id it was corrected from.
        if (
          account?.data.externalId !== externalId ||
          account.data.source.toLowerCase() !== source.toLowerCase()
        ) return;
        // Joining accounts keeps existing terms on their original records.
        // Include every retained ID when looking for a policy replay.
        if (kind === "policies") {
          const primary = account.data.consolidation
            ? await tx.get("accounts", account.data.consolidation.targetId)
            : account;
          if (!primary || primary.archivedAt) return;
          for (const id of primary.data.consolidatedAccountIds) joined.set(id, primary.id);
        }
        accounts.set(externalId, account);
      }),
      ...(["accounts", "policies"].includes(kind)
        ? []
        : wanted(rows, "externalId")
      ).map(async (externalId) => {
        const id = await tx.keyOwner(importKey(kind, { source, externalId }));
        const record = id ? await tx.get(kind, id) : null;
        if (record) attributed.set(externalId, record);
      }),
    ]);
  });
  const byName = new Map<string, Set<string>>();
  if (names.length) {
    const keys = names.flatMap(importNameReadings).map(nameLink);
    for (const account of await repository.linked(tenant, "accounts", keys)) {
      const root = account.data.consolidation?.targetId ?? account.id;
      for (const key of accountImportNames(account.data).flatMap(importNameReadings))
        byName.set(key, (byName.get(key) ?? new Set()).add(root));
    }
  }
  const matchesName = (name: string, account: AmsRecord<"accounts">, suppliedId: boolean) => {
    const roots = new Set(importNameReadings(name).flatMap((key) => [...(byName.get(key) ?? [])]));
    return (suppliedId || roots.size === 1) && roots.has(account.data.consolidation?.targetId ?? account.id);
  };
  const numbers =
    kind === "policies"
      ? wanted(rows, "number")
      : ["notes", "tasks"].includes(kind)
        ? wanted(rows, "policyNumber")
        : [];
  const terms = new Map<string, AmsRecord<"policies">>();
  if (numbers.length)
    for (const policy of await repository.linked(
      tenant,
      "policies",
      numbers.map(numberLink),
    )) {
      const { accountId, carrier, number, effectiveDate } = policy.data;
      const key = termOf(joined.get(accountId) ?? accountId, carrier, number, effectiveDate);
      // A voided term stays on record beside the one that replaced it.
      if (!terms.has(key) || terms.get(key)!.archivedAt) terms.set(key, policy);
    }
  return { accounts, attributed, terms, directoryEpoch, matchesName };
}
const termOf = (
  accountId: string,
  carrier: unknown,
  number: unknown,
  effectiveDate: unknown,
) =>
  JSON.stringify([
    accountId,
    String(carrier).toLowerCase(),
    String(number).toLowerCase(),
    effectiveDate,
  ]);
/** The agency's team, to resolve owner emails. Without it, emails are refused. */
export type ImportTeam = () => Promise<AmsMember[]>;
export async function planImport(
  actor: AmsActor,
  input: unknown,
  repository: AmsRepository,
  team?: ImportTeam,
): Promise<AmsImportPlan> {
  return (await prepareImport(actor, input, repository, team)).plan;
}
async function prepareImport(
  actor: AmsActor,
  input: unknown,
  repository: AmsRepository,
  team?: ImportTeam,
) {
  if (!["admin", "manager"].includes(actor.role))
    throw new AmsError(
      403,
      "manager_required",
      "An agency administrator or manager must review imports.",
    );
  const request = parseAms(AmsImportSchema, input);
  const { accounts, attributed, terms, directoryEpoch, matchesName } = await saved(
    repository,
    actor.tenantId,
    request,
  );
  const seen = new Set<string>();
  // An owner is named by the email they sign in to OpenAMS with. A previous
  // system's user ID is not an agency identity and is never accepted.
  const emails = request.rows.some(
    (row) => row.serviceOwnerEmail || row.producerEmail,
  );
  const members = emails && team ? await team() : null;
  const owner = (email: unknown, role: string) => {
    if (email === undefined || email === "") return null;
    if (!members)
      throw new Error(
        "Team emails are resolved by the running workspace. Leave the owner columns out of this check.",
      );
    const wanted = typeof email === "string" ? email.trim().toLowerCase() : "";
    const found = members.filter(
      (m) =>
        m.active &&
        amsCanWrite(m.role, "accounts") &&
        m.email.toLowerCase() === wanted,
    );
    // Never repeat a cell in a diagnostic.
    if (found.length !== 1)
      throw new Error(
        `The ${role} email matches no active team member. Invite them in Settings first, or leave it blank and assign the team after import.`,
      );
    return found[0].id;
  };
  const rows: AmsImportRow[] = request.rows.map((raw, index) => {
    const line = request.lines?.[index] ?? index + 2;
    try {
      if (request.kind === "accounts") {
        // Use the original name to check for key collisions without storing it twice.
        const { serviceOwnerEmail, producerEmail, generatedFromName, ...fields } = raw;
        const data = parseAms(AmsAccountSchema, {
          ...fields,
          source: request.source,
        });
        if (generatedFromName !== undefined && generatedFromName !== data.name)
          throw new Error("Use the original client name for an ID made by the importer.");
        if (!data.externalId)
          throw new Error(
            "Each account needs its stable external ID from the source system.",
          );
        if (data.leadIds.length)
          throw new Error("Quote links cannot be supplied by an import.");
        if (data.producerId || data.serviceOwnerId)
          throw new Error(
            "Assign agency team members after this import; external user IDs are not agency identities.",
          );
        if (data.email && !z.string().email().safeParse(data.email).success)
          throw new Error("Correct the email address.");
        data.serviceOwnerId = owner(serviceOwnerEmail, "service owner");
        data.producerId = owner(producerEmail, "producer");
        if (data.status === "archived")
          throw new Error(
            "Import active, inactive or prospect relationships; archival requires a separate reviewed action.",
          );
        const identity = data.externalId;
        if (seen.has(identity))
          throw new Error("Duplicate external ID inside this file.");
        seen.add(identity);
        const found = accounts.get(identity);
        if (generatedFromName && found && (
          found.data.name !== data.name ||
          found.data.address.postalCode !== data.address.postalCode
        ))
          throw new Error("Another client has this generated ID. Refresh and supply the correct client ID.");
        return {
          line,
          identity,
          status: found ? "existing" : "ready",
          message: found
            ? "Already imported; the current record will be preserved."
            : "New account",
          ...(found ? { recordId: found.id } : {}),
          data,
        };
      }
      const { accountExternalId, matchedAccountName, suppliedAccountId, ...values } = raw;
      if (typeof accountExternalId !== "string" || !accountExternalId)
        throw new Error(
          "Supply accountExternalId to match an imported account.",
        );
      const account = accounts.get(accountExternalId.trim());
      if (!account || account.archivedAt)
        throw new Error(
          "Import the active account from this source before its related records.",
        );
      if (suppliedAccountId !== undefined && suppliedAccountId !== accountExternalId)
        throw new Error("Check the source ID and supply the correct client ID.");
      if (
        matchedAccountName !== undefined &&
        (typeof matchedAccountName !== "string" ||
          !matchesName(matchedAccountName, account, suppliedAccountId !== undefined))
      )
        throw new Error("The client name is ambiguous or does not match the ID. Refresh and check the name and ID.");
      if (request.kind !== "policies") {
        const {
          externalId,
          sourceCreatedAt,
          sourceAuthor,
          policyNumber,
          policyCarrier,
          policyEffectiveDate,
          ...fields
        } = values;
        if (
          ["accountId", "policyId", "renewalId", "importOrigin"].some(
            (key) => key in fields,
          )
        )
          throw new Error(
            "Use external account and policy identities; internal links and source attribution are resolved by the import.",
          );
        const origin = parseAms(AmsImportOriginSchema, {
          source: request.source,
          externalId,
          sourceCreatedAt: sourceCreatedAt || null,
          sourceAuthor: sourceAuthor || "",
        });
        if (seen.has(origin.externalId))
          throw new Error("Duplicate external ID inside this file.");
        seen.add(origin.externalId);
        let policyId: string | null = null;
        if (policyNumber || policyCarrier || policyEffectiveDate) {
          if (!["notes", "tasks"].includes(request.kind))
            throw new Error("Policy links are supported on notes and tasks.");
          if (
            ![policyNumber, policyCarrier, policyEffectiveDate].every(
              (value) => typeof value === "string" && value.trim(),
            )
          )
            throw new Error(
              "Supply policyNumber, policyCarrier and policyEffectiveDate together to link a policy term.",
            );
          const policy = terms.get(
            termOf(account.id, policyCarrier, policyNumber, policyEffectiveDate),
          );
          if (!policy || policy.archivedAt)
            throw new Error(
              "Import the matching policy term before linking this activity.",
            );
          policyId = policy.id;
        }
        const data = parseAms(
          AMS_DATA_SCHEMAS[request.kind] as z.ZodType<Record<string, unknown>>,
          {
            ...fields,
            accountId: account.id,
            importOrigin: origin,
            ...(["notes", "tasks"].includes(request.kind) ? { policyId } : {}),
          },
        );
        if (
          request.kind === "tasks" &&
          (data.ownerId ||
            data.status !== "open" ||
            data.completedAt ||
            data.completedBy)
        )
          throw new Error(
            "Import open tasks without external user IDs. Assign an active agency owner after review; preserve completed activity as source-attributed notes.",
          );
        const found = attributed.get(origin.externalId);
        if (
          found &&
          (found.data as Record<string, unknown>).accountId !== account.id
        )
          throw new Error(
            "This source identity already belongs to another account. Resolve the source mapping before importing.",
          );
        if (
          found?.kind === "exposures" &&
          fields.values !== undefined &&
          digest((found as AmsRecord<"exposures">).data.values) !==
            digest(data.values)
        )
          throw new Error(
            "The matching exposure has different values. Compare the two records or supply a distinct exposure ID.",
          );
        return {
          line,
          identity: origin.externalId,
          status: found ? "existing" : "ready",
          message: found
            ? "Already imported; the current record and original attribution will be preserved."
            : `New ${request.kind === "notes" ? "source-attributed activity" : request.kind.slice(0, -1)}`,
          ...(found ? { recordId: found.id } : {}),
          data,
        };
      }
      const { producerEmail, ...term } = values;
      const data = parseAms(AmsPolicySchema, {
        ...term,
        accountId: account.id,
      });
      if (
        data.status !== "draft" ||
        data.cancellationDate ||
        data.nonrenewal ||
        data.previousPolicyId ||
        data.sourceDocumentId
      )
        throw new Error(
          "Imported terms begin as drafts. Review source evidence and record issuance separately.",
        );
      if (data.producerId || data.carrierId || data.exposureIds.length)
        throw new Error(
          "Link agency team members, carrier connections and exposures after import.",
        );
      data.producerId = owner(producerEmail, "producer");
      const identity = `${accountExternalId}:${data.carrier.toLowerCase()}:${data.number.toLowerCase()}:${data.effectiveDate}`;
      const key = termOf(
        account.data.consolidation?.targetId ?? account.id,
        data.carrier, data.number, data.effectiveDate,
      );
      if (seen.has(key))
        throw new Error("Duplicate policy term inside this file.");
      seen.add(key);
      const found = terms.get(key);
      if (found && found.data.accountId !== account.id)
        throw new Error("A joined account already has this policy term. Check its original client ID before retrying.");
      if (found && found.data.premiumCents !== data.premiumCents)
        throw new Error(
          "The matching policy term has a different premium. Compare the source and stored term before retrying. The stored term will be preserved.",
        );
      return {
        line,
        identity,
        status: found ? "existing" : "ready",
        message: found
          ? "Matching policy term already exists; it will be preserved."
          : "New draft term — issuance review required",
        ...(found ? { recordId: found.id } : {}),
        data: {
          ...data,
          sourceReference:
            data.sourceReference ||
            `Imported from ${request.source}; account ${accountExternalId}`,
        },
      };
    } catch (error) {
      // A validation path under values can contain an arbitrary CSV cell key.
      // Drop the entire diagnostic, including punctuation and embedded newlines.
      const message = error instanceof Error ? error.message : "Invalid row";
      return {
        line,
        identity: String(raw.externalId || raw.number || ""),
        status: "error",
        message: request.kind === "exposures" && /^values[.:]/.test(message)
          ? "values_json: use keys up to 100 characters and text up to 1000 characters, numbers or booleans."
          : message,
      };
    }
  });
  const plan: AmsImportPlan = {
    kind: request.kind,
    source: request.source,
    fingerprint: digest(request),
    rows,
    ready: rows.filter((r) => r.status === "ready").length,
    existing: rows.filter((r) => r.status === "existing").length,
    errors: rows.filter((r) => r.status === "error").length,
    premiumCents: rows
      .filter((r) => r.status === "ready")
      .reduce((sum, r) => sum + Number(r.data?.premiumCents || 0), 0),
  };
  return { plan, directoryEpoch };
}
export async function applyImport(
  actor: AmsActor,
  input: unknown,
  repository: AmsRepository,
  service: AmsService,
  expectedFingerprint: unknown,
  team?: ImportTeam,
) {
  const { plan, directoryEpoch } = await prepareImport(actor, input, repository, team);
  if (plan.fingerprint !== expectedFingerprint)
    throw new AmsError(
      409,
      "import_changed",
      "The import changed after review. Validate the file again.",
    );
  if (plan.errors)
    throw new AmsError(
      422,
      "import_invalid",
      "Correct every invalid row before applying this import. No rows were imported.",
    );
  const outcomes: {
    line: number;
    status: "created" | "existing" | "error";
    recordId?: string;
    message: string;
  }[] = [];
  const waiting: AmsImportRow[] = [];
  for (const row of plan.rows)
    if (row.status === "ready") waiting.push(row);
    else
      outcomes.push({
        line: row.line,
        status: "existing",
        recordId: row.recordId,
        message: row.message,
      });
  const save = async (rows: AmsImportRow[]) => {
    const results = await service.saveImport(
      actor,
      rows.map((row) => ({
        id: repeatableId({ fingerprint: plan.fingerprint, index: row.line }),
        kind: plan.kind,
        action: "create" as const,
        data: row.data!,
        reason: `Reviewed ${plan.source} import; CSV row ${row.line}; batch ${plan.fingerprint.slice(0, 12)}`,
      })),
      directoryEpoch,
    );
    results.forEach((result, index) =>
      outcomes.push({
        line: rows[index].line,
        status: "created",
        recordId: result.records[0].id,
        message: result.replayed
          ? "Recovered prior successful import."
          : "Imported.",
      }),
    );
  };
  // A refusal says the rows can't be saved. Anything else leaves the result unknown.
  const refused = (error: unknown): error is AmsError =>
    error instanceof AmsError && error.status < 500;
  const failed = (rows: AmsImportRow[], error: unknown) =>
    rows.forEach((row) =>
      outcomes.push({
        line: row.line,
        status: "error",
        message: refused(error)
          ? error.message
          : "The result is unconfirmed. Retry this exact file to reconcile it safely.",
      }),
    );
  const deadline = Date.now() + APPLY_TIME_MS;
  let stopped = false;
  while (waiting.length && !stopped) {
    if (Date.now() > deadline) {
      stopped = true;
      break;
    }
    const rows = waiting.splice(0, IMPORT_SET);
    try {
      await save(rows);
    } catch (error) {
      if (refused(error) && error.code === "import_changed") {
        // The whole snapshot expired. Individual retries cannot repair it.
        failed([...rows, ...waiting], error);
        break;
      }
      if (!refused(error)) {
        failed(rows, error);
        stopped = true;
      } else if (rows.length === 1) failed(rows, error);
      // Nothing in the set was saved. One row at a time finds the one at fault.
      else
        for (const [index, row] of rows.entries())
          try {
            await save([row]);
          } catch (error) {
            if (refused(error)) failed([row], error);
            else {
              failed(rows.slice(index), error);
              stopped = true;
              break;
            }
          }
    }
  }
  outcomes.sort((a, b) => a.line - b.line);
  return {
    fingerprint: plan.fingerprint,
    outcomes,
    totalRows: plan.rows.length,
    processedRows: outcomes.length,
    created: outcomes.filter((r) => r.status === "created").length,
    existing: outcomes.filter((r) => r.status === "existing").length,
    errors: outcomes.filter((r) => r.status === "error").length,
    /** It ended before every row had an answer. The same rows can be sent again. */
    stopped,
    complete:
      outcomes.length === plan.rows.length &&
      !outcomes.some((r) => r.status === "error"),
  };
}
