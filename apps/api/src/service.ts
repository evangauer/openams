import { completeReviewTask, guardPremiumReview, reviewPremium } from "./premium-review.js";
import type { StaySource } from "./submission-preparation.js";
import { checkBrokerPlan, checkLetterSource, guardBrokerWorkflow, type LetterVersions } from "./broker-of-record.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  guardPlacement,
  guardRenewal,
  recordRenewalDates,
  marketRenewal,
  requireRenewalReview,
} from "./renewal-marketing.js";
import {
  startService,
  progressService,
  checkEndorsement,
  awaitingDelivery,
  scheduleResult,
} from "./policy-servicing.js";
import {
  requireDownloadClearance,
  reviewDownload,
} from "./download-reconciliation.js";
import {
  changesId,
  prepareChanges,
  reconcileChanges,
  type RecordedRows,
  type ChangeFile,
  type changeReservation,
} from "./carrier-reconciliation.js";
import { assignCarrierWork, respondCarrierWork, syncCarrierWork } from "./carrier-work.js";
import { applyBinding, guardBinding, selectionPrice } from "./binding.js";
import {
  amsBasisPoints,
  copiesRenewalStep,
  isRenewalClosed,
  amsPolicyStatusAt,
  amsCalendarDate,
  AmsTimeZone,
  AmsSuggestionSchema,
  AmsTaskFollowUpSchema,
  AmsWorkspaceProfileSchema,
  AMS_DATA_SCHEMAS,
  AMS_FINANCIAL_KINDS,
  AmsCents,
  AmsCommandSchema,
  AmsDate,
  AmsIssuedPolicySchema,
  AmsSaleSchema,
  AmsId,
  AmsMarketActionSchema,
  carrierHandoff,
  carrierResponse,
  reconcileChangesInput,
  AmsDownloadReviewInputSchema,
  type AmsDownloadReviewInput,
  AmsBindingActionSchema,
  AmsLinkedEndorsementSchema,
  AmsPolicyServiceSchema,
  AmsRenewalMarketingSchema,
  AmsRenewalCheckInSchema,
  AmsPremiumReviewSchema,
  AmsServiceUpdateSchema,
  AmsCertificatePreparationSchema,
  AmsCertificateDeliverySchema,
  AmsCertificateMappingSchema,
  AmsFormFilingSchema,
  AmsFormLinkId,
  AmsFormSubmissionSchema,
  amsFormValueText,
  amsSubmissionAnswers,
  applicationApproval,
  checkMapping,
  DEFAULT_RENEWAL_LEAD_DAYS,
  entriesFrom,
  isNextTerm,
  unpricedCoverages,
  amsCanRead,
  amsCanWrite,
  type AmsActor,
  type AmsAudit,
  type AmsCommand,
  type AmsCommandResult,
  type AmsData,
  type AmsIssuedPolicy,
  type AmsKind,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import {
  AmsError,
  accountKey,
  accountOf,
  digest,
  importKey,
  importNameCheck,
  versioned,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";

import {
  calendarDays,
  nextTaskDate,
  reminderId,
  taskReminders,
  taskScheduleKey,
} from "./task-follow-up.js";

import {
  checkTrackedMarkets,
  recordMarketActivity,
  verifyMarketPacket,
} from "./market-activity.js";
import { changeAccounting, requireOpen } from "./accounting-setup.js";
import { guardCarrier } from "./carrier-directory.js";
import type { Ledger } from "./ledger.js";
import {
  postInvoice,
  recordPayment,
  recordPayments,
  reversePayment,
  voidInvoice,
} from "./agency-bill.js";
import {
  allocate,
  approvePay,
  payStatement,
  voidStatement,
} from "./producer-pay.js";
import {
  adjustCommission,
  matchStatement,
  postStatement,
  receive,
  reverseReceipt,
  settleCommission,
} from "./direct-bill.js";
import {
  correctPolicy,
  policyDependents,
  voidPolicy,
  type PolicyDependents,
} from "./policy-correction.js";
import {
  currentContents,
  endorsedContents,
  policiesListing,
  refuseListed,
  savePolicyItems,
  savesItems,
} from "./policy-items.js";
import { AccountRenewals, wantedFor } from "./account-renewals.js";
import {
  followRenewals,
  nextTermsOf,
  openRenewal,
  policiesToRenew,
  regroup,
  RENEWALS_CHECKED,
  takeOver,
  unclearNext,
} from "./renewal-opening.js";
import {
  checkOpportunityEdit,
  checkSale,
  closeOpportunity,
  followUpChanges,
  rescheduleOpportunity,
} from "./opportunity.js";

import {
  activeApplication,
  validateOverrides,
} from "./application-preparation.js";

type Schemas = typeof AMS_DATA_SCHEMAS;
const immutableKinds: AmsKind[] = [
  "workspace",
  "certificatetemplates",
  "applicationtemplates",
  "documents",
  "payments",
  "journals",
  "reminders",
  "correspondence",
  "formsubmissions",
  "carrierwork",
  "carrierchanges",
  "downloadreviews",
  "marketactivities",
  "producerpay",
  "accounting",
];
/** Records from before a field existed don't have it. A form sends its empty value. */
const orNothing = (value: unknown) =>
  value === 0 || value === "" || value === false ? null : (value ?? null);
/** What the public form endpoint hands over once a submission has been checked. */
const FormReceipt = AmsFormSubmissionSchema.pick({
  lines: true,
  contact: true,
  sections: true,
  files: true,
  digest: true,
})
  .extend({ submissionId: z.string().uuid(), promotionId: z.uuid().optional() })
  .strict();
export type AmsFormReceipt = z.input<typeof FormReceipt>;
/** A submission as plain text, for the note left on the account it is filed to. */
function submissionText(submission: AmsData<"formsubmissions">) {
  const lines = [`Form submission: ${submission.formName}`];
  if (submission.lines.length)
    lines.push(
      `Coverage requested: ${submission.lines.map((line) => line.label).join(", ")}`,
    );
  for (const section of submission.sections)
    section.items.forEach((item, index) => {
      lines.push(
        "",
        section.noun
          ? `${section.title}: ${item.title || `${section.noun} ${index + 1}`}`
          : section.title,
      );
      for (const answer of item.answers)
        lines.push(`${answer.label}: ${amsFormValueText(answer.value, answer.type)}`);
    });
  if (submission.files.length)
    lines.push("", `Files: ${submission.files.map((file) => file.name).join(", ")}`);
  const text = lines.join("\n");
  return text.length > 20_000 ? `${text.slice(0, 19_990)}\n[…]` : text;
}
type SubmissionItem =
  AmsData<"formsubmissions">["sections"][number]["items"][number];
function submissionAddress(item: SubmissionItem | undefined) {
  const value = item?.answers.find((answer) => answer.type === "address")?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return {
    line1: value.line1,
    line2: value.line2,
    city: value.city,
    state: value.state.toUpperCase(),
    postalCode: value.postalCode,
    country: "US",
  };
}
/** One agency record per insured, carrier, number and start of a term. */
const termKey = (policy: AmsData<"policies">) =>
  `policy:${policy.accountId}:${policy.carrier.toLowerCase()}:${policy.number.toLowerCase()}:${policy.effectiveDate}`;
/** Kinds whose imported records keep where they came from. */
const attributed: AmsKind[] = ["contacts", "exposures", "notes", "tasks"];
const invoiceKey = (invoice: AmsData<"invoices">) =>
  `invoice:${invoice.number.toLowerCase()}`;
/** What only one policy or invoice can have, until that one is corrected or put away. */
const numberKey = (kind: AmsKind, data: unknown) =>
  kind === "policies"
    ? termKey(data as AmsData<"policies">)
    : kind === "invoices"
      ? invoiceKey(data as AmsData<"invoices">)
      : null;
/** The unique key an imported row claims when it is saved. */
function importedKey({ kind, data }: AmsCommand) {
  if (kind === "accounts") return accountKey(data as AmsData<"accounts">);
  if (kind === "policies") return termKey(data as AmsData<"policies">);
  return importKey(
    kind,
    data.importOrigin as { source: string; externalId: string },
  );
}
const nonterminalRenewals = new Set([
  "review",
  "collecting",
  "marketing",
  "proposal",
  "waiting",
]);
const text = z.string().trim().min(1).max(2000);
const reviewedTerms = z.object({
  policies: z.array(z.object({
    id: AmsId,
    version: z.string().regex(/^[a-f0-9]{64}$/),
    // Older callers only send the version of the policy.
    client: z.object({
      source: z.string().trim().min(1).max(80),
      externalId: text,
      name: text.optional(),
      byName: z.boolean(),
    }).strict().optional(),
  }).strict()).min(1).max(50),
}).strict();

async function reviewTerms(repository: AmsRepository, actor: AmsActor, data: unknown) {
  if (!["admin", "manager"].includes(actor.role))
    throw new AmsError(
      403, "manager_required", "An agency administrator or manager must accept draft terms together.",
    );
  const { policies } = parseAms(reviewedTerms, data);
  const names = policies.flatMap(({ client }) => client?.name ? [client.name] : []);
  const epoch = names.length
    ? await repository.transact(actor.tenantId, (tx) => tx.directoryEpoch())
    : undefined;
  const matchesName = await importNameCheck(repository, actor.tenantId, names);
  return { policies, epoch, matchesName };
}

async function checkDirectory(tx: AmsTransaction, epoch?: number) {
  if (epoch !== undefined && (await tx.directoryEpoch()) !== epoch)
    throw new AmsError(409, "import_changed", "The client list changed. Refresh and validate the file again.");
}

export interface AmsServiceDependencies {
  repository: AmsRepository;
  members: (tenantId: string) => Promise<AmsMember[]>;
  portalEnabled?: (actor: AmsActor) => boolean;
  carrierWorkEnabled?: (tenantId: string) => boolean;
  changeFile?: (actor: AmsActor, sha256: string) => Promise<ChangeFile>;
  downloadNumber?: (
    actor: AmsActor,
    input: AmsDownloadReviewInput,
  ) => Promise<string>;
  now?: () => Date;
  createId?: () => string;
  certificateTemplates?: (tenantId: string) => Promise<string[]>;
  timeZone?: (tenantId: string) => Promise<string>;
}
export function parseAms<T>(schema: z.ZodType<T, unknown>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new AmsError(
    400,
    "invalid_request",
    `${issue?.path.join(".") || "Request"}: ${issue?.message || "invalid value"}`,
  );
}
/**
 * What a saved change answers to the person who made it. Recording a policy also saves its
 * commission, for one, and not everyone who records policies may read commissions.
 */
export function answerFor(
  { role }: AmsActor,
  result: AmsCommandResult,
): AmsCommandResult {
  const readable = ({ kind }: { kind: AmsKind }) => amsCanRead(role, kind);
  return {
    ...result,
    records: result.records.filter(readable),
    audit: { ...result.audit, records: result.audit.records.filter(readable) },
  };
}
/** The most reviewed import rows saved together. A set is saved whole or not at all. */
export const IMPORT_SET = 50;
/** What the calling workflow has already checked. Nothing here comes from a request. */
interface Verified {
  document?: boolean;
  staySource?: StaySource;
  letterVersions?: LetterVersions;
  import?: boolean;
  worker?: boolean;
  correspondence?: boolean;
  certificate?: boolean;
  form?: boolean;
  recorded?: RecordedRows;
  /** Last agency change seen when the recorder verified this policy number. */
  carrierSequence?: number;
  carrierReservation?: ReturnType<typeof changeReservation>;
  /** Renewals already read for this change, with others that are saved after it. */
  around?: AccountRenewals;
  /** Changes saved in one transaction, with what they all need read once. */
  together?: {
    tx: AmsTransaction;
    members: AmsMember[];
    workspace: AmsRecord<"workspace"> | null;
    timeZone: string;
  };
}
export class AmsService {
  constructor(private deps: AmsServiceDependencies) {}
  /** What each agency's renewals were last checked for, so another run that day costs nothing. */
  private renewalsOpened = new Map<string, string>();
  async execute(actor: AmsActor, input: unknown): Promise<AmsCommandResult> {
    return this.run(actor, input);
  }
  async recordCarrierChange(
    actor: AmsActor, command: AmsCommand, sequence: number,
    reservation: ReturnType<typeof changeReservation>,
  ) {
    return this.run(actor, command, { carrierSequence: sequence, carrierReservation: reservation });
  }
  /** Only the authenticated upload service supplies verified immutable file metadata. */
  async createDocument(
    actor: AmsActor,
    input: AmsCommand,
    letterVersions?: LetterVersions,
  ): Promise<AmsCommandResult> {
    if (input.action !== "create" || input.kind !== "documents")
      throw new AmsError(400, "invalid_upload", "Invalid document operation.");
    return this.run(actor, input, { document: true, letterVersions });
  }
  /** Only a reviewed, rendered submission can create an opportunity output. */
  async fileOpportunityOutput(actor: AmsActor, input: AmsCommand, staySource?: StaySource) {
    if (
      input.action !== "opportunity.prepare" ||
      input.kind !== "opportunities"
    )
      throw new AmsError(
        400,
        "invalid_output",
        "Invalid submission operation.",
      );
    return this.run(actor, input, { document: true, staySource });
  }
  /** Only the PDF ingestion/rendering routes may attest to template bytes or a generated draft. */
  async registerPdfTemplate(actor: AmsActor, input: AmsCommand) {
    if (
      input.action !== "create" ||
      !["certificatetemplates", "applicationtemplates"].includes(input.kind)
    )
      throw new AmsError(
        400,
        "invalid_template",
        "Invalid template operation.",
      );
    return this.run(actor, input, { certificate: true });
  }
  async prepareCertificate(actor: AmsActor, input: AmsCommand) {
    if (input.action !== "certificate.prepare" || input.kind !== "certificates")
      throw new AmsError(
        400,
        "invalid_preparation",
        "Invalid certificate operation.",
      );
    return this.run(actor, input, { certificate: true });
  }
  /**
   * Saves rows of a reviewed import together: all of them or none, each with its own
   * history and receipt. They may retain source attribution, never impersonate an
   * audit actor.
   */
  async saveImport(
    actor: AmsActor,
    rows: AmsCommand[],
    directoryEpoch?: number,
  ): Promise<AmsCommandResult[]> {
    if (!["admin", "manager"].includes(actor.role))
      throw new AmsError(
        403,
        "manager_required",
        "An agency administrator or manager must review imports.",
      );
    if (
      !rows.length ||
      rows.length > IMPORT_SET ||
      rows.some(
        ({ action, kind, data }) =>
          action !== "create" ||
          !(attributed.includes(kind)
            ? data.importOrigin
            : ["accounts", "policies"].includes(kind)),
      )
    )
      throw new AmsError(400, "invalid_import", "Invalid import operation.");
    const { repository } = this.deps;
    const [members, workspace, timeZone] = await Promise.all([
      this.deps.members(actor.tenantId),
      repository.get(actor.tenantId, "workspace", "agency"),
      this.deps.timeZone?.(actor.tenantId),
    ]);
    return repository.transact(actor.tenantId, async (tx) => {
      await checkDirectory(tx, directoryEpoch);
      // Read at once what each row would otherwise wait for in turn. The rest of the
      // agency waits for less time to save its own work.
      const accounts = new Set(
        rows.flatMap(({ data }) =>
          typeof data.accountId === "string" ? [data.accountId] : [],
        ),
      );
      await Promise.all([
        tx.get("workspace", "agency"),
        ...rows.flatMap((row) => [
          tx.receipt(row.id),
          tx.keyOwner(importedKey(row)),
        ]),
        ...[...accounts].flatMap((id) => [
          tx.get("accounts", id),
          tx.accountEpoch(id),
        ]),
      ]);
      const results: AmsCommandResult[] = [];
      for (const row of rows)
        results.push(
          await this.run(actor, row, {
            import: true,
            together: { tx, members, workspace, timeZone: timeZone ?? "UTC" },
          }),
        );
      return results;
    });
  }
  /**
   * Opens the renewals that have come close enough to their expiration, up to `limit`.
   * It looks once a day at everything that ends within the lead days.
   */
  private async openDueRenewals(
    tenantId: string,
    today: string,
    lead: number,
    limit: number,
    deadline: number,
  ) {
    const { repository } = this.deps;
    const pass = `${today}_${lead}`;
    if (!lead || this.renewalsOpened.get(tenantId) === pass)
      return { opened: [], more: false };
    if (Date.now() > deadline) return { opened: [], more: true };
    const checked = await repository.transact(tenantId, (tx) =>
      tx.keyOwner(RENEWALS_CHECKED),
    );
    const opened: AmsRecord[] = [];
    if (checked !== pass) {
      const due = await policiesToRenew(repository, tenantId, today, lead);
      let changed = false;
      for (let at = 0; at < due.length; at += limit) {
        const batch = due.slice(at, at + limit);
        const around = new AccountRenewals(repository, tenantId);
        await around.read(batch.flat().map(wantedFor));
        for (const together of batch) {
          if (opened.length >= limit || Date.now() > deadline)
            return { opened, more: true };
          try {
            const [policy] = together;
            const { records } = await this.run(
              {
                tenantId,
                userId: "ams_scheduler",
                name: "Automatic renewals",
                role: "admin",
              },
              {
                id: randomUUID(),
                action: "renewal.open",
                kind: "policies",
                recordId: policy.id,
                expectedVersion: policy.version,
                data: { policyIds: together.map(({ id }) => id) },
                reason: "",
              },
              { worker: true, around: around.only(policy.data.accountId) },
            );
            opened.push(...records);
          } catch (error) {
            // One that can't be opened never holds up the others.
            if (!(error instanceof AmsError) || error.status >= 500) throw error;
            // Someone saved the policy or its account meanwhile. The next run looks again.
            changed =
              ["stale_record", "account_changed", "write_conflict"].includes(
                error.code,
              ) || changed;
          }
        }
      }
      if (changed) return { opened, more: true };
      await repository.transact(tenantId, async (tx) => {
        const earlier = await tx.keyOwner(RENEWALS_CHECKED);
        if (earlier) await tx.release(RENEWALS_CHECKED, earlier);
        await tx.unique(RENEWALS_CHECKED, pass);
      });
    }
    this.renewalsOpened.set(tenantId, pass);
    return { opened, more: false };
  }
  /**
   * Internal in-app work only. No carrier actions, email sends or other external effects.
   * After the deadline it stops where it is, and `more` says that something is left.
   */
  async processDueReminders(
    tenantId: string,
    limit = 100,
    deadline = Number.POSITIVE_INFINITY,
  ) {
    const actor: AmsActor = {
      tenantId,
      userId: "ams_scheduler",
      name: "Agency reminders",
      role: "admin",
    };
    const now = this.deps.now?.() ?? new Date();
    const agency = (
      await this.deps.repository.get(tenantId, "workspace", "agency")
    )?.data;
    const zone = parseAms(
      AmsTimeZone,
      agency?.timeZone ?? (await this.deps.timeZone?.(tenantId)) ?? "UTC",
    );
    const day = amsCalendarDate(now, zone);
    const batch = Math.max(1, Math.min(limit, 100));
    const jobs = await this.deps.repository.dueReminders(tenantId, day, batch);
    const results: AmsCommandResult[] = [];
    let conflicts = 0;
    let late = false;
    for (const job of jobs) {
      late = Date.now() > deadline;
      if (late) break;
      try {
        results.push(
          await this.run(
            actor,
            {
              id: randomUUID(),
              action: "reminder.deliver",
              kind: "reminders",
              recordId: job.id,
              expectedVersion: job.version,
              data: {},
              reason: "Process due in-app reminder",
            },
            { worker: true },
          ),
        );
      } catch (error) {
        // Someone else changed or delivered it. The others go on.
        if (!(error instanceof AmsError) || error.status >= 500) throw error;
        conflicts++;
      }
    }
    const renewals = await this.openDueRenewals(
      tenantId,
      day,
      agency?.renewalLeadDays ?? DEFAULT_RENEWAL_LEAD_DAYS,
      batch,
      deadline,
    );
    return {
      processed: results.length,
      conflicts,
      more: late || jobs.length === limit || renewals.more,
      records: [
        ...renewals.opened,
        ...results.flatMap((result) => result.records),
      ],
    };
  }
  /** Only the publish route, which holds the public link index, may assign a link. */
  async publishForm(actor: AmsActor, command: AmsCommand) {
    if (command.action !== "form.publish" || command.kind !== "forms")
      throw new AmsError(400, "invalid_publish", "Invalid form operation.");
    return this.run(actor, command, { form: true });
  }
  /**
   * Saves a checked submission from the public form endpoint and opens its follow-up
   * task. Nothing else is created until a person files the submission to an account.
   */
  async receiveFormSubmission(
    tenantId: string,
    form: Pick<AmsRecord<"forms">, "id" | "version">,
    input: AmsFormReceipt,
  ) {
    const actor: AmsActor = {
      tenantId,
      userId: "ams_forms",
      name: "Hosted form",
      role: "admin",
    };
    return this.run(
      actor,
      {
        id: input.submissionId,
        action: "formSubmission.receive",
        kind: "forms",
        recordId: form.id,
        expectedVersion: form.version,
        data: input,
        reason: "",
      },
      { form: true },
    );
  }
  async fileCorrespondence(actor: AmsActor, command: AmsCommand) {
    if (command.action !== "correspondence.file" || command.kind !== "accounts")
      throw new AmsError(
        400,
        "invalid_filing",
        "Invalid email filing operation.",
      );
    return this.run(actor, command, { correspondence: true });
  }
  /** Only the recorder (carrier-recording.ts) says which rows it has just recorded. */
  async recheckRecorded(
    actor: AmsActor,
    command: AmsCommand,
    recorded: RecordedRows,
  ) {
    if (command.action !== "carrier.reconcile")
      throw new AmsError(400, "invalid_recording", "Invalid recheck.");
    return this.run(actor, command, { recorded });
  }
  private async run(
    actor: AmsActor,
    input: unknown,
    verified: Verified = {},
  ): Promise<AmsCommandResult> {
    const { recorded, together } = verified;
    const command = parseAms(AmsCommandSchema, input);
    let changes: Awaited<ReturnType<typeof prepareChanges>> | undefined;
    const assignment = command.action === "carrier.assign";
    const response = command.action === "carrier.respond";
    if (assignment || response) {
      if (command.kind !== "carrierwork" || !this.deps.carrierWorkEnabled?.(actor.tenantId) ||
          (assignment ? !amsCanRead(actor.role, "carrierwork") : actor.role !== "member"))
        throw new AmsError(403, "permission_denied", "You cannot update this download assignment.");
    } else if (command.action === "carrier.reconcile") {
      if (
        command.kind !== "carrierchanges" ||
        !this.deps.changeFile ||
        !amsCanRead(actor.role, "carrierchanges")
      )
        throw new AmsError(403, "permission_denied", "A manager must review carrier changes.");
      const input = parseAms(reconcileChangesInput, command.data);
      changes = await prepareChanges(
        this.deps.repository,
        actor,
        input,
        await this.deps.changeFile(actor, input.sha256),
        recorded,
      );
    } else if (
      !amsCanWrite(
        actor.role,
        verified.correspondence ? "correspondence" : command.kind,
      )
    )
      throw new AmsError(
        403,
        "permission_denied",
        "Your role cannot change these records.",
      );
    if (command.action === "opportunity.prepare" && !verified.document)
      throw new AmsError(
        403,
        "renderer_required",
        "Review the submission before filing it.",
      );
    if (
      ["reminder.deliver", "renewal.open"].includes(command.action) &&
      !verified.worker
    )
      throw new AmsError(
        403,
        "worker_required",
        "Reminders are delivered and due renewals are opened automatically.",
      );
    if (command.action === "correspondence.file" && !verified.correspondence)
      throw new AmsError(
        403,
        "verified_email_required",
        "File the original email through the email import or mailbox workflow.",
      );
    if (command.action === "certificate.prepare" && !verified.certificate)
      throw new AmsError(
        403,
        "renderer_required",
        "Prepare the PDF through the certificate workflow.",
      );
    if (
      (command.action === "form.publish" ||
        command.action === "formSubmission.receive") &&
      !verified.form
    )
      throw new AmsError(
        403,
        "form_workflow_required",
        "Publish forms and receive submissions through the form workflow.",
      );
    let download: { input: AmsDownloadReviewInput; number: string } | undefined;
    if (command.action === "opportunity.download") {
      if (
        command.kind !== "opportunities" ||
        !this.deps.downloadNumber ||
        !amsCanRead(actor.role, "downloadreviews")
      )
        throw new AmsError(
          403,
          "permission_denied",
          "A manager must review the carrier original.",
        );
      const input = parseAms(AmsDownloadReviewInputSchema, command.data);
      download = {
        input,
        number: await this.deps.downloadNumber(actor, input),
      };
    }
    if (
      command.items &&
      (!savesItems(command) || !amsCanWrite(actor.role, "exposures"))
    )
      throw new AmsError(
        403,
        "permission_denied",
        "Vehicles, people and property can't be saved with this change.",
      );
    if (command.renewalStep && (
      command.kind !== "renewalsheets" ||
      !["create", "update"].includes(command.action) ||
      !amsCanWrite(actor.role, "renewals")
    ))
      throw new AmsError(403, "permission_denied", "A renewal action can only accompany a sheet for that case.");
    const acceptance = command.action === "policy.issueMany"
      ? await reviewTerms(this.deps.repository, actor, command.data)
      : undefined;
    const selectedPrice =
      command.action === "opportunity.binding" && command.recordId && command.data.type === "select"
        ? await selectionPrice(this.deps.repository, actor.tenantId, command.recordId)
        : undefined;
    const approvedTemplates = command.action.startsWith("certificate.")
      ? ((await this.deps.certificateTemplates?.(actor.tenantId)) ?? [])
      : [];
    const members =
      together?.members ?? (await this.deps.members(actor.tenantId));
    const memberIds = new Set(
      members.filter((member) => member.active).map((member) => member.id),
    );
    const now = (this.deps.now?.() ?? new Date()).toISOString();
    const configuredWorkspace = together
      ? together.workspace
      : await this.deps.repository.get(actor.tenantId, "workspace", "agency");
    const timeZone = parseAms(
      AmsTimeZone,
      configuredWorkspace?.data.timeZone ??
        (command.action === "workspace.configure"
          ? command.data.timeZone
          : (together?.timeZone ??
            (await this.deps.timeZone?.(actor.tenantId)) ??
            "UTC")),
    );
    const createId = this.deps.createId ?? randomUUID;
    const fingerprint = digest(verified.letterVersions
      ? { command, letterVersions: verified.letterVersions }
      : command);
    // A consolidated account keeps its own portal conversations private, so an
    // open renewal that relies on one would lose its evidence mid-review.
    const portalRenewalIds: string[] = [];
    if (command.action === "account.consolidate" && command.recordId)
      for (let cursor: string | undefined; ; ) {
        const page = await this.deps.repository.list(
          actor.tenantId,
          "renewals",
          {
            accountId: command.recordId,
            cursor,
            limit: 100,
            includeArchived: "false",
          },
        );
        for (const { id, data } of page.items)
          if (
            nonterminalRenewals.has(data.stage) &&
            data.premiumReview?.intake?.some((i) => i.source.kind === "portal")
          )
            portalRenewalIds.push(id);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
    let dependents: PolicyDependents | undefined;
    const readDependents = async () => {
      if (
        (command.action === "policy.correct" ||
          command.action === "policy.void") &&
        command.recordId
      )
        dependents = await policyDependents(
          this.deps.repository,
          actor.tenantId,
          command.recordId,
        );
    };
    await readDependents();
    const around =
      verified.around ??
      new AccountRenewals(this.deps.repository, actor.tenantId);
    if (!verified.around) await around.expect(command);
    const listing =
      command.action === "archive" &&
      command.kind === "exposures" &&
      command.recordId
        ? await policiesListing(
            this.deps.repository,
            actor.tenantId,
            command.recordId,
          )
        : [];
    const change = async (tx: AmsTransaction): Promise<AmsCommandResult> => {
      const receipt = await tx.receipt(command.id);
      if (receipt) {
        if (receipt.actorId !== actor.userId || receipt.hash !== fingerprint)
          throw new AmsError(
            409,
            "idempotency_conflict",
            "This request identifier was already used for another change.",
          );
        return { ...receipt.result, replayed: true };
      }
      const records: AmsRecord[] = [];
      const workspace = await tx.get("workspace", "agency");
      const businessDate = amsCalendarDate(
        new Date(now),
        workspace?.data.timeZone ?? timeZone,
      );
      /** The version before each record saved. A change can save the same one twice. */
      const previousVersions = new Map<AmsRecord, string | null>();
      const requireRecord = async <K extends AmsKind>(
        kind: K,
        id: string,
        includeArchived = false,
      ): Promise<AmsRecord<K>> => {
        const record = await tx.get(kind, id);
        if (!record || (!includeArchived && record.archivedAt))
          throw new AmsError(
            404,
            "not_found",
            "This record does not exist in your agency or has been archived.",
          );
        return record;
      };
      const approvePreparation = async (
        preparation: z.infer<typeof AmsCertificatePreparationSchema>,
      ) => {
        if (preparation.templateId) {
          const template = await requireRecord(
            "certificatetemplates",
            preparation.templateId,
          );
          if (
            !template.data.revokedAt &&
            template.data.sha256 === preparation.templateSha256
          )
            return;
        } else if (approvedTemplates.includes(preparation.templateSha256))
          return;
        throw new AmsError(
          409,
          "certificate_template_not_approved",
          "This form edition is no longer approved. Prepare a new draft with an authorized template.",
        );
      };
      const canonicalAccount = async (id: string, includeArchived = false) => {
        const account = await requireRecord("accounts", id, includeArchived);
        if (!account.data.consolidation) return account;
        const target = await requireRecord(
          "accounts",
          account.data.consolidation.targetId,
          includeArchived,
        );
        if (
          target.data.consolidation ||
          !target.data.consolidatedAccountIds.includes(id)
        )
          throw new AmsError(
            409,
            "invalid_consolidation",
            "The account consolidation requires administrator review.",
          );
        return target;
      };
      const sameAccount = async (
        left: string,
        right: string,
        includeArchived = false,
      ) =>
        left === right ||
        (await canonicalAccount(left, includeArchived)).id ===
          (await canonicalAccount(right, includeArchived)).id;
      const validate = async <K extends AmsKind>(
        kind: K,
        data: AmsData<K>,
        id: string,
        previous?: AmsRecord<K>,
      ) => {
        const values = data as Record<string, unknown>;
        const accountId =
          typeof values.accountId === "string"
            ? values.accountId
            : kind === "accounts"
              ? id
              : null;
        // Money still settles for a client the agency no longer works with.
        const settling =
          AMS_FINANCIAL_KINDS.includes(kind) && command.action !== "create";
        if (kind !== "accounts" && kind !== "reminders" && accountId) {
          const client = await canonicalAccount(accountId, settling);
          // Another draft can appear under a retained ID after import review.
          // Check the same keys inside the write, including at bulk acceptance.
          if (kind === "policies" && (verified.import || command.action === "policy.issueMany")) {
            const policy = data as AmsData<"policies">;
            for (const other of [client.id, ...client.data.consolidatedAccountIds]) {
              if (other === accountId) continue;
              const key = termKey({ ...policy, accountId: other });
              const owner = await tx.keyOwner(key);
              const prior = owner && await tx.get("policies", owner);
              if (prior && !prior.archivedAt && termKey(prior.data) === key)
                throw new AmsError(409, "joined_policy_term",
                  "A joined account already has this policy term. Review the existing term before continuing.");
            }
          }
        }
        if (
          kind === "accounts" &&
          values.email &&
          !z.string().email().safeParse(values.email).success
        )
          throw new AmsError(
            422,
            "invalid_email",
            "Correct the account email address before saving. The original imported value remains unchanged.",
          );
        for (const field of ["ownerId", "producerId", "serviceOwnerId"])
          if (
            kind !== "reminders" &&
            // Closed exceptions retain former owners. Routing validates new assignments.
            kind !== "carrierwork" &&
            // A check-in cannot change the case owner, including former staff.
            !(kind === "renewals" && command.action === "renewal.checkIn") &&
            // A lost opportunity retains its original producer after reassignment.
            !(
              kind === "opportunities" &&
              command.action === "opportunity.reschedule"
            ) &&
            // Policies and money keep the producer they had, whoever has left since. So
            // does a client that a change to something else touches.
            !(
              (kind === "policies" ||
                AMS_FINANCIAL_KINDS.includes(kind) ||
                (kind === "accounts" && command.kind !== kind)) &&
              previous &&
              (previous.data as Record<string, unknown>)[field] === values[field]
            ) &&
            // Someone who left is still paid what they earned. Its workflow checks.
            kind !== "producerpay" &&
            !(
              settling &&
              ![
                "update",
                "commission.allocate",
                "invoice.allocate",
              ].includes(command.action)
            ) &&
            values[field] &&
            !memberIds.has(String(values[field])) &&
            // A new invoice or commission names whoever sold the policy.
            !(
              AMS_FINANCIAL_KINDS.includes(kind) &&
              field === "producerId" &&
              values.policyId &&
              (await tx.get("policies", String(values.policyId)))?.data
                .producerId === values[field]
            )
          )
            throw new AmsError(
              422,
              "invalid_owner",
              "Choose an active member of this agency.",
            );
        const checkReference = async <R extends AmsKind>(
          relatedKind: R,
          relatedId: unknown,
          includeArchived = false,
        ) => {
          if (typeof relatedId !== "string" || !relatedId) return;
          const related = await requireRecord(
            relatedKind,
            relatedId,
            includeArchived,
          );
          if (
            accountId &&
            accountOf(related) !== accountId &&
            (!accountOf(related) ||
              !(await sameAccount(accountOf(related)!, accountId, settling)))
          )
            throw new AmsError(
              422,
              "account_mismatch",
              "Related policies, documents, and work must belong to the same account.",
            );
          return related;
        };
        const linkedPolicy = await checkReference("policies", values.policyId);
        if (kind === "documents" && verified.letterVersions && accountId)
          await checkLetterSource(tx, verified.letterVersions, accountId, linkedPolicy);
        if (kind === "opportunities") {
          const deal = data as AmsData<"opportunities">;
          if (
            command.action !== "opportunity.reschedule" &&
            !members.some(
              (m) =>
                m.id === deal.producerId &&
                amsCanWrite(m.role, "opportunities"),
            )
          )
            throw new AmsError(
              422,
              "invalid_owner",
              "Choose a producer who can work on opportunities.",
            );
          const intake = await checkReference(
            "formsubmissions",
            deal.formSubmissionId,
          );
          if (intake && intake.data.status !== "filed")
            throw new AmsError(
              422,
              "unfiled_intake",
              "File the intake to this account first.",
            );
          if (intake && deal.preparation?.answerKeys.length) {
            const answers = new Set(
              amsSubmissionAnswers(intake.data).map((a) => a.key),
            );
            if (deal.preparation.answerKeys.some((key) => !answers.has(key)))
              throw new AmsError(
                422,
                "invalid_answer",
                "Select answers from the linked intake.",
              );
          }
          const prior = await checkReference(
            "opportunities",
            deal.previousOpportunityId,
          );
          if (
            prior &&
            (prior.data.stage !== "lost" ||
              (command.action === "create" &&
                prior.data.followUp?.mode === "do_not_contact"))
          )
            throw new AmsError(
              422,
              "invalid_attempt",
              "Choose a lost opportunity eligible for follow-up.",
            );
          if (linkedPolicy && linkedPolicy.data.status !== "active")
            throw new AmsError(
              422,
              "issued_term_required",
              "Choose an issued, active term on this account.",
            );
        }
        await checkReference("policies", values.previousPolicyId);
        await checkReference("renewals", values.renewalId);
        await checkReference("documents", values.sourceDocumentId);
        await checkReference("documents", values.documentId);
        await checkReference("documents", values.supersedesId);
        if (kind === "certificates" && values.serviceId) {
          await checkReference("services", values.serviceId);
          const request = await requireRecord(
            "services",
            String(values.serviceId),
          );
          if (request.data.type !== "certificate")
            throw new AmsError(
              422,
              "certificate_service_required",
              "Choose a certificate service request for this account.",
            );
        }
        await checkReference("invoices", values.invoiceId);
        await checkReference("commissions", values.adjustsCommissionId);
        for (const [field, relatedKind] of [
          ["policyIds", "policies"],
          ["replacementPolicyIds", "policies"],
          ["documentIds", "documents"],
        ] as const) {
          const ids = values[field];
          if (Array.isArray(ids)) {
            if (new Set(ids).size !== ids.length)
              throw new AmsError(
                422,
                "duplicate_reference",
                "Select each related record once.",
              );
            const taskFiles = kind === "tasks" && field === "documentIds";
            if (taskFiles && ids.length && (!accountId || !amsCanRead(actor.role, "documents")))
              throw new AmsError(422, "task_files", "Attach files only on a task with an accessible account.");
            // An archived file must not prevent completing an existing task.
            const retained = taskFiles
              ? (previous?.data as AmsData<"tasks"> | undefined)?.documentIds
              : undefined;
            for (const relatedId of ids)
              await checkReference(relatedKind, relatedId, retained?.includes(relatedId));
          }
        }
        const itemsOf = (record: unknown): string[] =>
          kind === "opportunities"
            ? ((record as AmsData<"opportunities"> | undefined)?.preparation
                ?.contents?.exposureIds ?? [])
            : ((record as { exposureIds?: string[] } | undefined)
                ?.exposureIds ?? []);
        const items = itemsOf(data);
        if (new Set(items).size !== items.length)
          throw new AmsError(
            422,
            "duplicate_reference",
            "List each vehicle, person or property once.",
          );
        // An item archived after it was listed stays part of that record's history.
        const listed = new Set(itemsOf(previous?.data));
        for (const item of items)
          await checkReference("exposures", item, listed.has(item));
        if (kind === "accounts") {
          const account = data as AmsData<"accounts">;
          for (const collection of [
            account.insuredEntities,
            account.customFields,
          ]) {
            if (
              new Set(collection.map((item) => item.id)).size !==
              collection.length
            )
              throw new AmsError(
                422,
                "duplicate_identity",
                "Give each entity and custom field its own identity.",
              );
          }
          if (
            new Set(
              account.customFields.map((field) => field.label.toLowerCase()),
            ).size !== account.customFields.length
          )
            throw new AmsError(
              422,
              "duplicate_field",
              "Use a distinct label for each custom field.",
            );
          if (
            new Set(account.relationships.map((item) => item.accountId))
              .size !== account.relationships.length
          )
            throw new AmsError(
              422,
              "duplicate_relationship",
              "Record each related account once.",
            );
          const ownRoot = account.consolidation?.targetId || id;
          for (const relationship of account.relationships) {
            const other = await canonicalAccount(relationship.accountId);
            if (other.id === ownRoot || relationship.accountId === id)
              throw new AmsError(
                422,
                "self_relationship",
                "Choose a different account for this relationship.",
              );
          }
          const stored = previous && (await tx.get("accounts", id));
          if (
            stored?.data.insuredEntities.some(
              (entity) =>
                !account.insuredEntities.some((item) => item.id === entity.id),
            )
          )
            throw new AmsError(
              422,
              "entity_history_required",
              "Mark an insured entity inactive instead of deleting its identity.",
            );
        }
        const number = numberKey(kind, data);
        if (number) {
          const owner = await tx.keyOwner(number);
          const holder = owner && owner !== id ? await tx.get(kind, owner) : null;
          // An earlier version left a draft every number it ever had.
          if (
            holder &&
            (holder.archivedAt || numberKey(kind, holder.data) !== number)
          )
            await tx.release(number, holder.id);
          await tx.unique(number, id);
        }
        if (kind === "renewalsheets") {
          const sheet = data as AmsData<"renewalsheets">;
          const prior = (previous as AmsRecord<"renewalsheets"> | undefined)?.data;
          // Unchanged history must not block unrelated edits after a term
          // is archived, corrected or moved out of a consolidated account.
          for (const letter of sheet.brokerLetters || []) {
            if (prior?.brokerLetters?.some(old =>
              old.policyId === letter.policyId && old.status === letter.status)) continue;
            const policy = await checkReference("policies", letter.policyId);
            if (!policy || policy.data.expirationDate !== sheet.expirationDate)
              throw new AmsError(422, "broker_term", "Choose a policy with this renewal date.");
            if (policy.data.accountId !== sheet.accountId)
              await checkBrokerPlan(tx, await canonicalAccount(sheet.accountId), policy, sheet.accountId);
          }
          for (const item of sheet.items) {
            if (!item.documentId) continue;
            if (!item.received || !amsCanRead(actor.role, "documents"))
              throw new AmsError(422, "sheet_file", "Link an accessible account file to a received item.");
            await checkReference("documents", item.documentId,
              prior?.items.some(old => old.documentId === item.documentId));
          }
          await tx.unique(`renewal-sheet:${sheet.accountId}:${sheet.expirationDate}`, id);
        }
        if (kind === "statements") {
          const statement = data as AmsData<"statements">;
          await tx.unique(
            `statement:${statement.carrier.toLowerCase()}:${statement.reference.toLowerCase()}`,
            id,
          );
        }
        if (kind === "accounts" && values.externalId)
          await tx.unique(accountKey(data as AmsData<"accounts">), id);
        if (values.importOrigin) {
          const origin = values.importOrigin as {
            source: string;
            externalId: string;
          };
          await tx.unique(importKey(kind, origin), id);
        }
        if (kind === "claims") {
          const date = String(values.dateOfLoss);
          const reported = String(values.reportedDate);
          if (date > businessDate || reported > businessDate)
            throw new AmsError(
              422,
              "future_claim_date",
              "Record a loss already reported to the agency. Loss and reported dates cannot be later than today.",
            );
          if (reported < date)
            throw new AmsError(
              422,
              "invalid_claim_dates",
              "The date reported to the agency must be on or after the loss date.",
            );
          const policy = await requireRecord(
            "policies",
            String(values.policyId),
          );
          if (
            date < policy.data.effectiveDate ||
            date >= policy.data.expirationDate ||
            amsPolicyStatusAt(policy.data, date) === "cancelled"
          )
            throw new AmsError(
              422,
              "loss_outside_term",
              "The loss date is outside this recorded policy term. Select the applicable term; coverage is not being determined here.",
            );
        }
      };
      // An older sheet may have inherited the case action on first save.
      // Check the old values BEFORE changing the owner or clearing a closed case.
      // The explicit sheet update, if any, must still produce just one revision.
      let updatingCopyOf: AmsData<"renewals"> | undefined;
      const save = async <K extends AmsKind>(
        kind: K,
        value: unknown,
        previous?: AmsRecord<K>,
        options: { id?: string; archivedAt?: string | null } = {},
      ): Promise<AmsRecord<K>> => {
        let data = parseAms(
          AMS_DATA_SCHEMAS[kind] as unknown as z.ZodType<AmsData<K>>,
          value,
        );
        if (kind === "renewals") {
          recordRenewalDates(
            data as AmsData<"renewals">,
            previous as AmsRecord<"renewals"> | undefined,
            command.action, now, businessDate,
          );
        }
        if (kind === "renewalsheets" && updatingCopyOf && previous?.id === command.recordId &&
          copiesRenewalStep(data as AmsData<"renewalsheets">, updatingCopyOf)) {
          data = { ...data, nextAction: "", ownerId: null, dueDate: null };
        }
        if (Buffer.byteLength(JSON.stringify(data)) > 128_000)
          throw new AmsError(
            413,
            "record_too_large",
            "Keep each record under 128 KB; attach supporting files as documents.",
          );
        const id = previous?.id ?? options.id ?? createId();
        if (
          kind === "services" &&
          ((data as AmsData<"services">).postBind ||
            (previous?.data as AmsData<"services"> | undefined)?.postBind) &&
          ![
            "policy.service",
            "service.progress",
            "policy.endorse",
            "policyChange.apply",
            "policyChange.withdraw",
          ].includes(command.action)
        )
          throw new AmsError(
            409,
            "servicing_required",
            "Use post-bind servicing to preserve the policy, evidence and outcome.",
          );
        if (kind === "renewals") {
          guardPremiumReview(
            data as AmsData<"renewals">,
            previous as AmsRecord<"renewals"> | undefined,
            command.action,
          );
          guardRenewal(
            data as AmsData<"renewals">,
            previous as AmsRecord<"renewals"> | undefined,
            command.action,
          );
        }
        if (kind === "opportunities") {
          await guardPlacement(
            { tx },
            data as AmsData<"opportunities">,
            previous as AmsRecord<"opportunities"> | undefined,
            command.action,
          );
          const prior = (previous as AmsRecord<"opportunities"> | undefined)
            ?.data.applicationDrafts;
          for (const draft of (data as AmsData<"opportunities">)
            .applicationDrafts || []) {
            const existing = prior?.find(
              (d) => d.templateId === draft.templateId,
            );
            if (existing && digest(existing) === digest(draft)) continue;
            validateOverrides(
              await requireRecord("applicationtemplates", draft.templateId),
              draft,
            );
          }
          guardBinding(
            data as AmsData<"opportunities">,
            previous as AmsRecord<"opportunities"> | undefined,
            command.action,
          );
          if (command.action !== "opportunity.market")
            checkTrackedMarkets(
              (data as AmsData<"opportunities">).markets,
              (previous as AmsRecord<"opportunities"> | undefined)?.data
                .markets || [],
            );
          checkOpportunityEdit(
            data as AmsData<"opportunities">,
            previous as AmsRecord<"opportunities"> | undefined,
            businessDate,
          );
        }
        if (kind === "carriers")
          await guardCarrier(
            tx,
            actor,
            data as AmsData<"carriers">,
            previous as AmsRecord<"carriers"> | undefined,
            id,
            options.archivedAt,
          );
        const previousTask =
          kind === "tasks"
            ? (previous as AmsRecord<"tasks"> | undefined)
            : undefined;
        let scheduleChanged = false;
        if (kind === "tasks") {
          const candidate = {
            ...previous,
            id,
            data,
            archivedAt:
              options.archivedAt === undefined
                ? (previous?.archivedAt ?? null)
                : options.archivedAt,
          } as AmsRecord<"tasks">;
          const d = data as AmsData<"tasks">;
          if ((previousTask?.data.renewalReview || d.renewalReview) &&
              !["renewal.review", "renewal.close", "renewal.market"].includes(command.action))
            throw new AmsError(409, "renewal_review", "Manage this follow-up in Renewal marketing.");
          const hasReminders =
            d.followUp.reminderDaysBefore !== null ||
            d.followUp.escalationAfterDays !== null;
          scheduleChanged = previousTask
            ? taskScheduleKey(candidate) !== taskScheduleKey(previousTask) &&
              (previousTask.data.reminderGeneration > 0 || hasReminders)
            : hasReminders;
          data = {
            ...d,
            reminderGeneration:
              (previousTask?.data.reminderGeneration ?? 0) +
              (scheduleChanged ? 1 : 0),
          } as AmsData<K>;
          if (
            (d.followUp.reminderDaysBefore !== null ||
              d.followUp.escalationAfterDays !== null ||
              d.followUp.repeatEveryDays !== null) &&
            !d.ownerId
          )
            throw new AmsError(
              422,
              "owner_required",
              "Assign a task owner before enabling follow-ups.",
            );
          if (
            d.followUp.escalationOwnerId &&
            !members.some(
              (m) =>
                m.id === d.followUp.escalationOwnerId &&
                m.active &&
                ["admin", "manager"].includes(m.role),
            )
          )
            throw new AmsError(
              422,
              "invalid_escalation_owner",
              "Choose an active agency manager for escalation.",
            );
        }
        await validate(kind, data, id, previous);
        // A corrected or voided term gives back what it was first entered as, and
        // a draft invoice its number.
        const held = previous && numberKey(kind, previous.data);
        if (held && (options.archivedAt || held !== numberKey(kind, data)))
          await tx.release(held, id);
        const record = versioned({
          id,
          kind,
          revision: (previous?.revision ?? 0) + 1,
          createdAt: previous?.createdAt ?? now,
          updatedAt: now,
          createdBy: previous?.createdBy ?? actor.userId,
          updatedBy: actor.userId,
          archivedAt:
            options.archivedAt === undefined
              ? (previous?.archivedAt ?? null)
              : options.archivedAt,
          data,
        });
        if (kind === "tasks") await guardBrokerWorkflow(tx, record as AmsRecord<"tasks">);
        previousVersions.set(record, previous?.version ?? null);
        tx.put(record);
        records.push(record);
        if (kind === "renewals" && previous) {
          const before = previous.data as AmsData<"renewals">;
          const after = data as AmsData<"renewals">;
          if (!isRenewalClosed(before.stage) && !previous.archivedAt &&
            (before.nextAction || before.ownerId || before.followUpDate) &&
            (record.archivedAt || isRenewalClosed(after.stage) ||
              before.nextAction !== after.nextAction || before.ownerId !== after.ownerId ||
              before.followUpDate !== after.followUpDate)) {
            const account = await canonicalAccount(before.accountId);
            const policies = await Promise.all(before.policyIds.map(id => tx.get("policies", id)));
            const dates = new Set(policies.map(p => p?.data.expirationDate || before.expirationDate));
            for (const source of [account.id, ...account.data.consolidatedAccountIds]) {
              for (const date of dates) {
                const sheetId = await tx.keyOwner(`renewal-sheet:${source}:${date}`);
                if (!sheetId) continue;
                const copy = await tx.get("renewalsheets", sheetId);
                if (!copy || copy.archivedAt || !copiesRenewalStep(copy.data, before)) continue;
                if (command.kind === "renewalsheets" && command.recordId === copy.id) {
                  updatingCopyOf = before;
                } else {
                  await save("renewalsheets", {
                    ...copy.data, nextAction: "", ownerId: null, dueDate: null,
                  }, copy);
                }
              }
            }
          }
        }
        if (kind === "tasks" && scheduleChanged) {
          if (previousTask)
            for (const type of ["due", "escalation"] as const) {
              const old = await tx.get(
                "reminders",
                reminderId(id, previousTask.data.reminderGeneration, type),
              );
              if (old && !["dismissed", "cancelled"].includes(old.data.status))
                await save(
                  "reminders",
                  {
                    ...old.data,
                    status: "cancelled",
                    queueKey: null,
                    detail: "The task or its follow-up schedule changed.",
                  },
                  old,
                );
            }
          for (const reminder of taskReminders(record as AmsRecord<"tasks">))
            await save("reminders", reminder.data, undefined, {
              id: reminder.id,
            });
        }
        return record;
      };
      let setup: Promise<AmsRecord<"accounting"> | null> | undefined;
      const accounting = () => (setup ??= tx.get("accounting", "agency"));
      const journal: Ledger["journal"] = async ({
        source,
        amounts,
        reversalOf = null,
        ...posting
      }) => {
        // A credit applied to an invoice posts nothing, but still changes that day.
        requireOpen((await accounting())?.data, posting.date);
        const entries = entriesFrom(amounts);
        if (!entries.length) return;
        return save("journals", {
          accountId: accountOf(source),
          policyId: "policyId" in source.data ? source.data.policyId : null,
          ...posting,
          sourceKind: source.kind,
          sourceId: source.id,
          reversalOf,
          entries,
        });
      };
      const expectedCommission = async (
        policy: AmsRecord<"policies">,
        premiumCents: number,
        transactionDate: string,
        transaction: AmsData<"commissions">["transaction"],
      ) => {
        const expectedCents = amsBasisPoints(
          premiumCents,
          policy.data.commissionBps,
        );
        if (policy.data.billing !== "direct" || !expectedCents) return;
        await save("commissions", {
          accountId: policy.data.accountId,
          policyId: policy.id,
          carrier: policy.data.carrier,
          transaction,
          transactionDate,
          premiumCents,
          expectedCents,
          producerId: policy.data.producerId,
          notes: `Expected from recorded ${transaction.replaceAll("_", " ")} at ${policy.data.commissionBps / 100}% commission. Review against the carrier statement.`,
        });
      };
      const renewals = {
        tx,
        save,
        today: businessDate,
        now,
        members,
        workspace,
        canonicalAccount,
        around,
        saved: records,
      };
      /** The account's producer, when they still work here. */
      const currentProducer = async (accountId: string) => {
        const { producerId } = (await canonicalAccount(accountId)).data;
        return producerId && memberIds.has(producerId) ? producerId : null;
      };
      /** An issued policy makes the account a client and gives it a producer. */
      const welcomeClient = async (policy: AmsRecord<"policies">) => {
        if (
          !["active", "scheduled"].includes(
            amsPolicyStatusAt(policy.data, businessDate),
          )
        )
          return;
        const account = await canonicalAccount(policy.data.accountId);
        if (!["prospect", "inactive"].includes(account.data.status)) return;
        await save(
          "accounts",
          {
            ...account.data,
            status: "active",
            producerId:
              account.data.producerId ??
              (memberIds.has(policy.data.producerId ?? "")
                ? policy.data.producerId
                : null),
          },
          account,
        );
      };
      /** What follows from issued terms: commission, the client and its renewals. */
      const issued = async (...policies: AmsRecord<"policies">[]) => {
        for (const policy of policies) {
          await expectedCommission(
            policy,
            policy.data.premiumCents,
            policy.data.effectiveDate,
            policy.data.previousPolicyId ? "renewal" : "new_business",
          );
          await welcomeClient(policy);
        }
        await followRenewals(renewals, policies.map((policy) => ({ policy })));
      };
      /** Records a policy the carrier has already issued, in one step. */
      const addIssued = async (
        input: AmsIssuedPolicy,
        accountId: string,
        previousPolicyId: string | null = null,
      ) => {
        if (!amsCanWrite(actor.role, "policies"))
          throw new AmsError(
            403,
            "permission_denied",
            "Your role cannot record policies.",
          );
        const policy = await save("policies", {
          ...input,
          accountId: (await canonicalAccount(accountId)).id,
          previousPolicyId,
          status: "active",
        });
        await issued(policy);
        return policy;
      };
      const adds = [
        "create",
        "policy.add",
        "payment.recordMany",
        "producerpay.approve",
      ].includes(command.action);
      // One record for the whole agency, made by its first change.
      const single =
        command.action === "workspace.configure" ||
        command.action.startsWith("accounting.");
      const original = single
        ? command.action === "workspace.configure"
          ? workspace
          : await accounting()
        : adds || changes
          ? null
          : command.recordId
            ? await requireRecord(
                command.kind,
                command.recordId,
                command.action === "restore",
              )
            : null;
      if (
        single &&
        ((command.recordId && command.recordId !== "agency") ||
          (!original && command.expectedVersion))
      )
        throw new AmsError(
          409,
          "stale_record",
          "Refresh agency setup before saving.",
        );
      if (!adds && !changes && !(single && !original)) {
        if (!original)
          throw new AmsError(
            400,
            "record_required",
            "Select the record to change.",
          );
        // Former assignees must not learn whether the manager has edited the case.
        if (response && (original as AmsRecord<"carrierwork">).data.ownerId !== actor.userId)
          throw new AmsError(403, "permission_denied", "This assignment is no longer available to you.");
        if (!command.expectedVersion)
          throw new AmsError(
            428,
            "version_required",
            "A current record version is required.",
          );
        if (original.version !== command.expectedVersion)
          throw new AmsError(
            409,
            "stale_record",
            "Someone changed this record. Refresh it and review your changes before saving again.",
          );
      }
      // Both records participate in this command's version checks, audit and retry.
      // Never copy an editable case action into a separately mutable planning step.
      if (command.renewalStep) {
        const { id, expectedVersion, ...step } = command.renewalStep;
        const renewal = await requireRecord("renewals", id);
        if (renewal.version !== expectedVersion)
          throw new AmsError(409, "stale_record", "The renewal changed. Refresh before saving the sheet.");
        const sheet = parseAms(AMS_DATA_SCHEMAS.renewalsheets, {
          ...original?.data, ...command.data,
        });
        const d = renewal.data;
        if (!(await sameAccount(d.accountId, sheet.accountId)))
          throw new AmsError(422, "unrelated_renewal", "Choose a renewal for this account.");
        let matches = false;
        for (const policyId of d.policyIds) {
          const policy = await tx.get("policies", policyId);
          if (policy && !policy.archivedAt && policy.data.expirationDate === sheet.expirationDate) {
            matches = true;
            break;
          }
        }
        if (!matches)
          throw new AmsError(422, "unrelated_renewal", "Choose a renewal for this expiration.");
        this.validateGenericUpdate(renewal, step);
        await save("renewals", { ...d, ...step }, renewal);
      }
      const servicing = {
        tx,
        today: businessDate,
        by: actor.userId,
        at: now,
        role: actor.role,
        canonicalAccount,
        portalEnabled: this.deps.portalEnabled?.(actor) ?? false,
        members,
        sameAccount,
        renewals,
      };
      if (command.items) {
        const moved =
          command.action === "policy.correct" ? command.data.accountId : null;
        const accountId = String(
          moved ||
            (original ? accountOf(original) : command.data.accountId) ||
            "",
        );
        await savePolicyItems(
          { tx, save, sameAccount },
          (await canonicalAccount(accountId)).id,
          command.items,
        );
      }
      const reason = () => {
        if (!command.reason.trim())
          throw new AmsError(
            422,
            "reason_required",
            "Record the reason for this change.",
          );
        return command.reason;
      };

      const books = {
        tx,
        save,
        journal,
        requireRecord,
        canonicalAccount,
        reason,
        today: businessDate,
        now,
        commandId: command.id,
        createId,
        explained: !!command.reason.trim(),
        accounting,
        members,
        actor,
      };
      const work = { ...servicing, defaultOwnerId: workspace?.data.defaultOwnerId };
      if ((assignment || response) && original?.kind === "carrierwork") {
        const record = original as AmsRecord<"carrierwork">;
        const data = assignment
          ? assignCarrierWork(work, record.data, parseAms(carrierHandoff, command.data))
          : respondCarrierWork(work, record, parseAms(carrierResponse, command.data), now);
        await save("carrierwork", data, record);
      } else if (changes) {
        const id = changesId(changes.input.sha256);
        const prior = await tx.get("carrierchanges", id);
        if (prior?.id !== command.recordId || prior?.version !== command.expectedVersion)
          throw new AmsError(409, "stale_record", "Refresh the change review before saving.");
        const batch = await reconcileChanges(
          tx, changes, prior, businessDate, now, actor.userId,
        );
        const checked = await save("carrierchanges", batch, prior ?? undefined, { id });
        await syncCarrierWork(work, save, checked);
      } else if (
        command.action === "workspace.configure" &&
        command.kind === "workspace"
      ) {
        const { calendarAcknowledged: _ack, ...profile } = parseAms(
          AmsWorkspaceProfileSchema.extend({
            calendarAcknowledged: z.literal(true),
          }).strict(),
          command.data,
        );
        if (
          profile.defaultOwnerId &&
          !members.some(
            (member) =>
              member.id === profile.defaultOwnerId &&
              member.active &&
              amsCanWrite(member.role, "tasks"),
          )
        )
          throw new AmsError(
            422,
            "invalid_owner",
            "Choose an active teammate with task access as the default owner.",
          );
        // A screen that doesn't show these leaves them as they are.
        const downloadRules = profile.downloadRules ?? workspace?.data.downloadRules;
        const address = profile.address ?? workspace?.data.address;
        await save(
          "workspace",
          {
            ...profile,
            ...(downloadRules && { downloadRules }),
            ...(address && { address }),
          },
          workspace ?? undefined,
          { id: "agency" },
        );
      } else if (
        command.action === "correspondence.file" &&
        original?.kind === "accounts"
      ) {
        const payload = parseAms(
          z
            .object({
              message: AMS_DATA_SCHEMAS.correspondence.omit({
                filedBy: true,
                filedAt: true,
              }),
              documents: z
                .array(
                  z
                    .object({ id: AmsId, data: AMS_DATA_SCHEMAS.documents })
                    .strict(),
                )
                .min(1)
                .max(31),
              shareWithAgency: z.literal(true),
            })
            .strict(),
          command.data,
        );
        if (
          payload.message.accountId !== original.id ||
          payload.documents.some((d) => d.data.accountId !== original.id)
        )
          throw new AmsError(
            422,
            "account_mismatch",
            "The filed email must belong to this account.",
          );
        const id = `correspondence_${digest({ sha256: payload.message.sha256 }).slice(0, 48)}`;
        const existing = await tx.get("correspondence", id);
        if (existing)
          throw new AmsError(
            409,
            "email_already_filed",
            "This original email is already filed in this agency. Find it in Correspondence before filing another copy.",
          );
        await tx.unique(`correspondence:${payload.message.sha256}`, id);
        for (const document of payload.documents)
          await save("documents", document.data, undefined, {
            id: document.id,
          });
        await save(
          "correspondence",
          { ...payload.message, filedBy: actor.userId, filedAt: now },
          undefined,
          { id },
        );
      } else if (
        command.action === "account.startWorkflow" &&
        original?.kind === "accounts"
      ) {
        const account = original as AmsRecord<"accounts">;
        if (account.data.consolidation)
          throw new AmsError(
            409,
            "consolidated_account",
            "Start the workflow from the primary account.",
          );
        const input = parseAms(
          z
            .object({
              title: text,
              policyId: AmsId.nullable().default(null),
              renewalId: AmsId.nullable().default(null),
              steps: z
                .array(
                  z
                    .object({
                      title: text,
                      description: z.string().trim().max(10000).default(""),
                      ownerId: AmsId.nullable().default(null),
                      dueDate: AmsDate,
                      priority: z
                        .enum(["low", "normal", "high", "urgent"])
                        .default("normal"),
                    })
                    .strict(),
                )
                .min(1)
                .max(30),
            })
            .strict(),
          command.data,
        );
        for (const [index, step] of input.steps.entries())
          await save("tasks", {
            ...step,
            accountId: account.id,
            policyId: input.policyId,
            renewalId: input.renewalId,
            workflow: {
              id: command.id,
              title: input.title,
              step: index + 1,
              total: input.steps.length,
            },
          });
      } else if (
        command.action === "account.bulkAssign" &&
        original?.kind === "accounts"
      ) {
        if (!["admin", "manager"].includes(actor.role))
          throw new AmsError(
            403,
            "manager_required",
            "An agency administrator or manager must review team assignment.",
          );
        reason();
        const input = parseAms(
          z
            .object({
              accounts: z
                .array(
                  z
                    .object({
                      id: AmsId,
                      version: z.string().regex(/^[a-f0-9]{64}$/),
                    })
                    .strict(),
                )
                .min(1)
                .max(50),
              producerId: AmsId.nullable().optional(),
              serviceOwnerId: AmsId.nullable().optional(),
            })
            .strict(),
          command.data,
        );
        if (
          input.producerId === undefined &&
          input.serviceOwnerId === undefined
        )
          throw new AmsError(
            422,
            "no_changes",
            "Select an account team change.",
          );
        if (
          new Set(input.accounts.map((item) => item.id)).size !==
            input.accounts.length ||
          !input.accounts.some((item) => item.id === original.id)
        )
          throw new AmsError(
            422,
            "invalid_selection",
            "Review a distinct set of selected accounts.",
          );
        for (const selected of input.accounts) {
          const account = await requireRecord("accounts", selected.id);
          if (account.version !== selected.version)
            throw new AmsError(
              409,
              "stale_record",
              "An account changed. Refresh and review the selected accounts before assigning the team.",
            );
          if (account.data.consolidation)
            throw new AmsError(
              409,
              "consolidated_account",
              "Assign the team on primary accounts.",
            );
          await save(
            "accounts",
            {
              ...account.data,
              ...(input.producerId !== undefined
                ? { producerId: input.producerId }
                : {}),
              ...(input.serviceOwnerId !== undefined
                ? { serviceOwnerId: input.serviceOwnerId }
                : {}),
            },
            account,
          );
        }
      } else if (
        command.action === "account.consolidate" &&
        original?.kind === "accounts"
      ) {
        if (!["admin", "manager"].includes(actor.role))
          throw new AmsError(
            403,
            "manager_required",
            "An agency administrator or manager must review account consolidation.",
          );
        reason();
        const input = parseAms(
          z
            .object({
              targetId: AmsId,
              targetVersion: z.string().regex(/^[a-f0-9]{64}$/),
            })
            .strict(),
          command.data,
        );
        const source = original as AmsRecord<"accounts">;
        const target = await requireRecord("accounts", input.targetId);
        if (target.version !== input.targetVersion)
          throw new AmsError(
            409,
            "stale_record",
            "The destination account changed. Refresh and review both accounts.",
          );
        if (
          source.id === target.id ||
          source.data.consolidation ||
          target.data.consolidation ||
          source.data.consolidatedAccountIds.length
        )
          throw new AmsError(
            409,
            "invalid_consolidation",
            "Choose a standalone duplicate and a primary account. Consolidated groups cannot be nested.",
          );
        if (target.data.consolidatedAccountIds.length >= 20)
          throw new AmsError(
            422,
            "consolidation_limit",
            "This account has reached its 20 retained identities. Administrator review is required.",
          );
        const group = [
          target,
          ...(await Promise.all(
            target.data.consolidatedAccountIds.map((id) =>
              requireRecord("accounts", id),
            ),
          )),
        ];
        const allIds = new Set([source.id, ...group.map((item) => item.id)]);
        if (
          [source, ...group].some((item) =>
            item.data.relationships.some((link) => allIds.has(link.accountId)),
          )
        )
          throw new AmsError(
            422,
            "related_account_conflict",
            "These accounts have a business relationship. Review and remove that relationship before treating them as duplicates.",
          );
        const entityIds = group.flatMap((item) =>
          item.data.insuredEntities.map((entity) => entity.id),
        );
        if (
          source.data.insuredEntities.some((entity) =>
            entityIds.includes(entity.id),
          )
        )
          throw new AmsError(
            422,
            "entity_identity_conflict",
            "The accounts share an insured entity identity. Review the source records before consolidation.",
          );
        for (const id of portalRenewalIds) {
          const open = await tx.get("renewals", id);
          if (
            !open ||
            open.archivedAt ||
            !nonterminalRenewals.has(open.data.stage) ||
            !open.data.premiumReview?.intake?.some(
              (i) => i.source.kind === "portal",
            )
          )
            continue;
          const owner = members.find((m) => m.id === open.data.ownerId);
          throw new AmsError(
            409,
            "open_portal_renewal",
            `${source.data.name} has an open renewal that relies on a client portal conversation: "${open.data.title}", owned by ${owner?.name ?? "no one yet"}. That conversation stays with this account and would no longer open after consolidation. Record the renewal outcome first, then consolidate.`,
          );
        }
        const epoch = await tx.accountEpoch(target.id);
        const primary = await save(
          "accounts",
          {
            ...target.data,
            consolidatedAccountIds: [
              ...target.data.consolidatedAccountIds,
              source.id,
            ],
          },
          target,
        );
        await save(
          "accounts",
          {
            ...source.data,
            consolidation: {
              targetId: target.id,
              at: now,
              by: actor.userId,
              targetEpoch: epoch + 1,
              targetVersion: primary.version,
              sourceProfileDigest: digest(source.data),
            },
          },
          source,
        );
      } else if (
        command.action === "account.undoConsolidation" &&
        original?.kind === "accounts"
      ) {
        if (!["admin", "manager"].includes(actor.role))
          throw new AmsError(
            403,
            "manager_required",
            "An agency administrator or manager must review account consolidation.",
          );
        reason();
        parseAms(z.object({}).strict(), command.data);
        const source = original as AmsRecord<"accounts">;
        const merge = source.data.consolidation;
        if (!merge)
          throw new AmsError(
            409,
            "not_consolidated",
            "This account is not consolidated.",
          );
        const target = await canonicalAccount(source.id);
        if (
          (await tx.accountEpoch(target.id)) !== merge.targetEpoch ||
          target.version !== merge.targetVersion ||
          digest({ ...source.data, consolidation: null }) !==
            merge.sourceProfileDigest
        )
          throw new AmsError(
            409,
            "consolidation_in_use",
            "Work has been recorded on this account since consolidation. Automatic undo is unavailable; a reviewed separation is required.",
          );
        await save("accounts", { ...source.data, consolidation: null }, source);
        await save(
          "accounts",
          {
            ...target.data,
            consolidatedAccountIds: target.data.consolidatedAccountIds.filter(
              (id) => id !== source.id,
            ),
          },
          target,
        );
      } else if (command.action === "create") {
        if (command.data.importOrigin && !verified.import)
          throw new AmsError(
            422,
            "reviewed_import_required",
            "Retain source attribution through the reviewed import workflow.",
          );
        if (command.kind === "policychanges")
          throw new AmsError(
            422,
            "lifecycle_required",
            "Schedule changes from the issued policy term.",
          );
        if (
          immutableKinds.includes(command.kind) &&
          !(command.kind === "documents" && verified.document) &&
          !(
            ["certificatetemplates", "applicationtemplates"].includes(
              command.kind,
            ) && verified.certificate
          )
        )
          throw new AmsError(
            400,
            "specialized_action_required",
            "Use the document upload or financial posting workflow.",
          );
        this.requireInitialState(command.kind, command.data);
        if (
          command.kind === "accounts" &&
          Array.isArray(command.data.leadIds) &&
          command.data.leadIds.length
        )
          throw new AmsError(
            422,
            "server_owned_field",
            "Link quote work through the existing account/quote workflow.",
          );
        let creation = command.data;
        if (command.kind === "certificates" && creation.holderId) {
          const holder = await requireRecord(
            "certificateholders",
            String(creation.holderId),
          );
          creation = {
            ...creation,
            holderName: holder.data.name,
            holderAddress: holder.data.address,
            holderEmail: holder.data.email,
          };
        }
        if (
          ["commissions", "invoices"].includes(command.kind) &&
          creation.policyId
        ) {
          const policy = await requireRecord(
            "policies",
            parseAms(AmsId, creation.policyId),
          );
          if (
            command.kind === "commissions" &&
            policy.data.billing !== "direct"
          )
            throw new AmsError(
              422,
              "direct_bill_required",
              "Commission on an agency-billed policy is recorded with its invoice or return.",
            );
          creation = {
            ...creation,
            producerId: creation.producerId ?? policy.data.producerId,
          };
        }
        const created = await save(command.kind, creation);
        if (created.kind === "renewals")
          await takeOver(
            renewals,
            (created as AmsRecord<"renewals">).data.accountId,
            (created as AmsRecord<"renewals">).data.policyIds,
            created.id,
          );
      } else if (command.action === "update" && original) {
        if (
          immutableKinds.includes(command.kind) ||
          command.kind === "notes" ||
          command.kind === "statements" ||
          command.kind === "policychanges"
        )
          throw new AmsError(
            409,
            "immutable_record",
            "Keep the original record; add a new note, document revision, or reversing transaction.",
          );
        if (
          original.kind === "suggestions" &&
          original.createdBy !== actor.userId
        )
          throw new AmsError(
            403,
            "author_required",
            "Only the person who made a suggestion can edit it. Add your support instead.",
          );
        this.validateGenericUpdate(original, command.data);
        let merged = {
          ...original.data,
          ...command.data,
          ...(original.kind === "certificates"
            ? { preparation: null, documentId: null, status: "requested" }
            : {}),
        };
        if (
          original.kind === "certificates" &&
          command.data.holderId &&
          command.data.holderId !==
            (original as AmsRecord<"certificates">).data.holderId
        ) {
          const holder = await requireRecord(
            "certificateholders",
            String(command.data.holderId),
          );
          merged = {
            ...merged,
            holderName: holder.data.name,
            holderAddress: holder.data.address,
            holderEmail: holder.data.email,
          };
        }
        const saved = await save(command.kind, merged, original);
        if (original.kind === "renewals" && "policyIds" in command.data)
          await regroup(
            renewals,
            saved as AmsRecord<"renewals">,
            original as AmsRecord<"renewals">,
          );
      } else if (
        (command.action === "archive" || command.action === "restore") &&
        original
      ) {
        if (
          immutableKinds.includes(command.kind) ||
          [
            "renewalsheets",
            "invoices",
            "commissions",
            "certificates",
            "policies",
            "statements",
            "opportunities",
            "policychanges",
          ].includes(command.kind)
        )
          throw new AmsError(
            409,
            "lifecycle_required",
            "Use this record’s lifecycle controls so its history remains complete.",
          );
        if (!["admin", "manager"].includes(actor.role))
          throw new AmsError(
            403,
            "manager_required",
            "An agency administrator or manager must archive or restore records.",
          );
        if (
          original.kind === "accounts" &&
          (original as AmsRecord<"accounts">).data.consolidation
        )
          throw new AmsError(
            409,
            "consolidated_account",
            "Archive the primary account, or review separation before archiving a retained identity.",
          );
        reason();
        if (command.action === "archive" && original.kind === "exposures")
          refuseListed(listing, businessDate);
        if (command.action === "restore" && !original.archivedAt)
          throw new AmsError(
            409,
            "not_archived",
            "This record is not archived.",
          );
        let data = original.data;
        // Archival is record metadata, not an account relationship. Older
        // releases replaced the relationship with "archived"; recover it from
        // the immutable pre-archive revision rather than guessing "active".
        if (
          original.kind === "accounts" &&
          (original as AmsRecord<"accounts">).data.status === "archived"
        ) {
          const previous = await tx.revision(
            "accounts",
            original.id,
            original.revision - 1,
          );
          if (
            !previous ||
            previous.kind !== "accounts" ||
            previous.archivedAt ||
            (previous as AmsRecord<"accounts">).data.status === "archived"
          )
            throw new AmsError(
              409,
              "archive_history_required",
              "The original account relationship is missing from history. Review the archive history before restoring this account.",
            );
          data = {
            ...(original as AmsRecord<"accounts">).data,
            status: (previous as AmsRecord<"accounts">).data.status,
          };
        }
        await save(original.kind, data, original, {
          archivedAt: command.action === "archive" ? now : null,
        });
      } else if (command.action === "policy.add") {
        if (command.kind !== "policies")
          throw new AmsError(400, "invalid_policy", "Enter an issued policy.");
        const { accountId, ...input } = parseAms(
          AmsIssuedPolicySchema.extend({ accountId: AmsId }).strict(),
          command.data,
        );
        await addIssued(input, accountId);
      } else if (
        command.action === "renewal.open" &&
        original?.kind === "policies"
      ) {
        const { policyIds } = parseAms(
          z.object({ policyIds: z.array(AmsId).min(1).max(100) }).strict(),
          command.data,
        );
        const together: AmsRecord<"policies">[] = [];
        for (const id of policyIds) {
          const policy = await tx.get("policies", id);
          const { accountId, expirationDate } = (
            original as AmsRecord<"policies">
          ).data;
          if (
            policy?.data.accountId === accountId &&
            policy.data.expirationDate === expirationDate
          )
            together.push(policy);
        }
        if (!(await openRenewal(renewals, together)))
          throw new AmsError(
            409,
            "renewal_not_due",
            "This policy has a renewal or does not need one yet.",
          );
      } else if (
        command.action === "policy.service" &&
        original?.kind === "policies"
      ) {
        const input = parseAms(AmsPolicyServiceSchema, command.data);
        const result = await startService(
          servicing,
          original as AmsRecord<"policies">,
          input,
        );
        const created =
          result.kind === "renewals"
            ? await save("renewals", result.data, result.previous, {
                id: result.id,
                archivedAt: null,
              })
            : await save(
                "services",
                result.data,
                undefined,
                result.id ? { id: result.id } : {},
              );
        for (const item of result.requirements || []) {
          await save(
            "services",
            {
              ...item.data,
              postBind: { ...item.data.postBind!, blocksId: created.id },
            },
            item,
          );
        }
        if (result.parent) {
          const parent = result.parent;
          const work = parent.data.postBind!;
          await save(
            "services",
            {
              ...parent.data,
              postBind: {
                ...work,
                blockingIds: [...(work.blockingIds || []), created.id],
              },
            },
            parent,
          );
        }
      } else if (
        command.action === "service.progress" &&
        original?.kind === "services"
      ) {
        const service = original as AmsRecord<"services">;
        if (!service.data.postBind || !service.data.policyId)
          throw new AmsError(
            409,
            "servicing_required",
            "Choose a post-bind request.",
          );
        const { policyVersion, event } = parseAms(
          AmsServiceUpdateSchema,
          command.data,
        );
        const term = await requireRecord("policies", service.data.policyId);
        const next = await progressService(
          servicing,
          service,
          term,
          policyVersion,
          event,
        );
        await save("services", next, service);
      } else if (
        command.action.startsWith("policy.") &&
        original?.kind === "policies"
      ) {
        const policy = original as AmsRecord<"policies">;
        const issueDraft = async (
          draft: AmsRecord<"policies">,
          evidence: { sourceReference: string; sourceDocumentId?: string | null },
        ) => {
          if (draft.data.status !== "draft")
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Only a draft can be recorded as issued.",
            );
          await requireDownloadClearance(servicing, draft);
          return save(
            "policies",
            { ...draft.data, ...evidence, status: "active" },
            draft,
          );
        };
        const correction = {
          tx,
          actor,
          now,
          save,
          dependents,
          renewals,
          canonicalAccount,
          expectedCommission,
        };
        if (command.action === "policy.correct") {
          reason();
          // Correcting only a vehicle, person or property leaves the policy as it is.
          if (!records.length || Object.keys(command.data).length)
            await followRenewals(renewals, [
              {
                policy: await correctPolicy(correction, policy, command.data),
                before: policy,
                left: dependents?.automaticRenewals[0],
              },
            ]);
        } else if (command.action === "policy.void") {
          parseAms(z.object({}).strict(), command.data);
          reason();
          await followRenewals(renewals, [
            { policy: await voidPolicy(correction, policy), before: policy },
          ]);
        } else if (command.action === "policy.issue") {
          await issued(
            await issueDraft(
              policy,
              parseAms(
                z
                  .object({
                    sourceReference: text,
                    sourceDocumentId: AmsId.nullable().optional(),
                  })
                  .strict(),
                command.data,
              ),
            ),
          );
        } else if (acceptance) {
          // All selected drafts are recorded or none. A matching policy version
          // alone cannot tell us whether a name still identifies one client.
          reason();
          await checkDirectory(tx, acceptance.epoch);
          if (
            new Set(acceptance.policies.map((item) => item.id)).size !==
              acceptance.policies.length ||
            !acceptance.policies.some((item) => item.id === policy.id)
          )
            throw new AmsError(
              422,
              "invalid_selection",
              "Review a distinct set of selected draft terms.",
            );
          const terms: AmsRecord<"policies">[] = [];
          for (const selected of acceptance.policies) {
            const draft = await requireRecord("policies", selected.id);
            if (draft.version !== selected.version)
              throw new AmsError(
                409,
                "stale_record",
                "A term changed. Refresh and review the selected terms before accepting them.",
              );
            const { client } = selected;
            if (client) {
              const account = await requireRecord("accounts", draft.data.accountId);
              if (
                account.data.externalId !== client.externalId ||
                account.data.source.toLowerCase() !== client.source.toLowerCase() ||
                (client.name && !acceptance.matchesName(client.name, account, !client.byName))
              )
                throw new AmsError(409, "import_changed",
                  "The client match changed. Refresh and review the selected terms again.");
            }
            if (!draft.data.sourceReference.trim())
              throw new AmsError(
                422,
                "evidence_required",
                `Term ${draft.data.number} has no source reference. Record its issuance on the policy with its evidence.`,
              );
            terms.push(
              await issueDraft(draft, {
                sourceReference: draft.data.sourceReference,
              }),
            );
          }
          // One of them may be the next term of another, so all are issued first.
          await issued(...terms);
        } else if (command.action === "policy.endorse") {
          if (policy.data.status !== "active")
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Only an active policy can be endorsed.",
            );
          const input = parseAms(AmsLinkedEndorsementSchema, command.data);
          const linked = await checkEndorsement(servicing, policy, input);
          const { serviceRequest, ...change } = input;
          if (
            change.effectiveDate < policy.data.effectiveDate ||
            change.effectiveDate >= policy.data.expirationDate
          )
            throw new AmsError(
              422,
              "date_outside_term",
              "The endorsement date must be within the policy term.",
            );
          if (policy.data.premiumCents + change.premiumDeltaCents < 0)
            throw new AmsError(
              422,
              "invalid_premium",
              "An endorsement cannot reduce the term premium below zero.",
            );
          if (
            amsPolicyStatusAt(policy.data, change.effectiveDate) === "cancelled"
          )
            throw new AmsError(
              422,
              "change_during_cancellation",
              "The endorsement date falls within a recorded cancellation. Review the carrier evidence first.",
            );
          const endorsement = { ...policy.data, ...endorsedContents(change) };
          if (change.effectiveDate > businessDate) {
            reason();
            if (command.items?.some((item) => item.expectedVersion))
              throw new AmsError(
                422,
                "change_not_due",
                "Changes to a vehicle, person or property already on the account apply today. Save them when the endorsement takes effect.",
              );
            // Applying it later must not be the first time its contents are checked.
            await validate(
              "policies",
              parseAms(AMS_DATA_SCHEMAS.policies, endorsement),
              policy.id,
              policy,
            );
            if (change.sourceDocumentId) {
              const document = await requireRecord(
                "documents",
                change.sourceDocumentId,
              );
              if (
                !(await sameAccount(
                  document.data.accountId,
                  policy.data.accountId,
                ))
              )
                throw new AmsError(
                  422,
                  "account_mismatch",
                  "The endorsement evidence must belong to this account.",
                );
            }
            const scheduled = await save("policychanges", {
              ...(serviceRequest && { serviceId: serviceRequest.id }),
              accountId: policy.data.accountId,
              policyId: policy.id,
              name: `${policy.data.number} · endorsement ${change.effectiveDate}`,
              baseVersion: policy.version,
              change,
            });
            if (linked)
              await save(
                "services",
                awaitingDelivery(
                  linked.service,
                  linked.work,
                  { ...linked.issuance, scheduledId: scheduled.id },
                  businessDate,
                ),
                linked.service,
              );
          } else {
            reason();
            const endorsed = await save(
              "policies",
              {
                ...endorsement,
                premiumCents:
                  policy.data.premiumCents + change.premiumDeltaCents,
                sourceReference: change.sourceReference,
                sourceDocumentId:
                  change.sourceDocumentId ?? policy.data.sourceDocumentId,
                notes: change.notes ?? policy.data.notes,
              },
              policy,
            );
            if (linked)
              await save(
                "services",
                awaitingDelivery(
                  linked.service,
                  linked.work,
                  { ...linked.issuance, appliedRevision: endorsed.revision },
                  businessDate,
                ),
                linked.service,
              );
            await expectedCommission(
              policy,
              change.premiumDeltaCents,
              change.effectiveDate,
              "endorsement",
            );
          }
        } else if (command.action === "policy.cancel") {
          if (policy.data.status !== "active")
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Only an active policy can be cancelled.",
            );
          const { returnPremiumCents, ...change } = parseAms(
            z
              .object({
                effectiveDate: AmsDate,
                sourceReference: text,
                returnPremiumCents: AmsCents.nullable().optional(),
              })
              .strict(),
            command.data,
          );
          if (
            change.effectiveDate < policy.data.effectiveDate ||
            change.effectiveDate > policy.data.expirationDate
          )
            throw new AmsError(
              422,
              "date_outside_term",
              "The cancellation date must fall within this term.",
            );
          if ((returnPremiumCents ?? 0) > policy.data.premiumCents)
            throw new AmsError(
              422,
              "return_exceeds_premium",
              "The return premium can't be more than the term premium.",
            );
          const { returnPremiumCents: _earlier, ...kept } = policy.data;
          const cancelled = await save(
            "policies",
            {
              ...kept,
              status: "cancelled",
              cancellationDate: change.effectiveDate,
              cancellationReason: reason(),
              sourceReference: change.sourceReference,
              ...(returnPremiumCents != null && { returnPremiumCents }),
            },
            policy,
          );
          await expectedCommission(
            cancelled,
            -(returnPremiumCents ?? 0),
            change.effectiveDate,
            "cancellation",
          );
          await followRenewals(renewals, [{ policy: cancelled, before: policy }]);
        } else if (command.action === "policy.returnPremium") {
          if (policy.data.status !== "cancelled" || !policy.data.cancellationDate)
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Record the cancellation first. Its return premium goes on a cancelled policy.",
            );
          const { returnPremiumCents } = parseAms(
            z.object({ returnPremiumCents: AmsCents }).strict(),
            command.data,
          );
          reason();
          if (returnPremiumCents > policy.data.premiumCents)
            throw new AmsError(
              422,
              "return_exceeds_premium",
              "The return premium can't be more than the term premium.",
            );
          const before = policy.data.returnPremiumCents;
          if (returnPremiumCents === before)
            throw new AmsError(
              422,
              "no_changes",
              "This return premium is already recorded.",
            );
          // Commission follows the change, so an earlier amount stays as it was reconciled.
          await expectedCommission(
            await save("policies", { ...policy.data, returnPremiumCents }, policy),
            (before ?? 0) - returnPremiumCents,
            businessDate,
            "cancellation",
          );
        } else if (command.action === "policy.reinstate") {
          if (policy.data.status !== "cancelled")
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Only a cancelled policy can be reinstated.",
            );
          const change = parseAms(
            z
              .object({
                effectiveDate: AmsDate,
                sourceReference: text,
                sourceDocumentId: AmsId.nullable().optional(),
              })
              .strict(),
            command.data,
          );
          if (
            !policy.data.cancellationDate ||
            !policy.data.cancellationReason ||
            !policy.data.sourceReference
          )
            throw new AmsError(
              409,
              "cancellation_evidence_required",
              "The recorded cancellation is missing its date or evidence. Review the policy history before reinstating it.",
            );
          if (
            change.effectiveDate < policy.data.cancellationDate ||
            change.effectiveDate >= policy.data.expirationDate
          )
            throw new AmsError(
              422,
              "date_outside_term",
              "The reinstatement must be on or after cancellation and before this term expires.",
            );
          if (change.sourceDocumentId) {
            const document = await requireRecord(
              "documents",
              change.sourceDocumentId,
            );
            if (
              !(await sameAccount(
                document.data.accountId,
                policy.data.accountId,
              ))
            )
              throw new AmsError(
                422,
                "account_mismatch",
                "The reinstatement evidence must belong to this account.",
              );
          }
          const { returnPremiumCents, ...restored } = policy.data;
          const reinstated = await save(
            "policies",
            {
              ...restored,
              status: "active",
              cancellationDate: null,
              cancellationReason: "",
              reinstatements: [
                ...(policy.data.reinstatements ?? []),
                {
                  cancellationDate: policy.data.cancellationDate,
                  cancellationReason: policy.data.cancellationReason,
                  cancellationReference: policy.data.sourceReference,
                  effectiveDate: change.effectiveDate,
                  sourceReference: change.sourceReference,
                  sourceDocumentId: change.sourceDocumentId ?? null,
                  reason: reason(),
                  recordedAt: now,
                  recordedBy: actor.userId,
                  ...(returnPremiumCents !== undefined && {
                    returnPremiumCents,
                  }),
                },
              ],
              sourceReference: change.sourceReference,
            },
            policy,
          );
          // The premium that was to come back stays with the carrier after all.
          await expectedCommission(
            reinstated,
            returnPremiumCents ?? 0,
            change.effectiveDate,
            "adjustment",
          );
          await followRenewals(renewals, [{ policy: reinstated, before: policy }]);
        } else if (
          command.action === "policy.nonrenew" ||
          command.action === "policy.withdrawNonrenewal"
        ) {
          if (policy.data.status !== "active")
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Record nonrenewal notices against an issued, uncancelled term.",
            );
          if (command.action === "policy.nonrenew") {
            const notice = parseAms(
              z.object({ noticeDate: AmsDate, sourceReference: text }).strict(),
              command.data,
            );
            if (notice.noticeDate > businessDate)
              throw new AmsError(
                422,
                "future_notice",
                "Record a notice that has actually been received.",
              );
            if (policy.data.nonrenewal)
              throw new AmsError(
                409,
                "notice_exists",
                "Withdraw the existing notice before recording a replacement.",
              );
            await followRenewals(renewals, [
              {
                policy: await save(
                  "policies",
                  { ...policy.data, nonrenewal: { ...notice, reason: reason() } },
                  policy,
                ),
                before: policy,
              },
            ]);
          } else {
            parseAms(
              z.object({ sourceReference: text }).strict(),
              command.data,
            );
            if (!policy.data.nonrenewal)
              throw new AmsError(
                409,
                "notice_missing",
                "This term has no recorded nonrenewal notice.",
              );
            reason();
            await followRenewals(renewals, [
              {
                policy: await save(
                  "policies",
                  { ...policy.data, nonrenewal: null },
                  policy,
                ),
                before: policy,
              },
            ]);
          }
        } else if (command.action === "policy.renew") {
          if (!["active", "expired"].includes(policy.data.status))
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Select the active or expired term being renewed.",
            );
          const contents = await currentContents(tx, policy.data);
          // The carrier may already have issued the next term.
          const { issued: evidence, ...terms } = command.data;
          const next = parseAms(AMS_DATA_SCHEMAS.policies, {
            ...contents,
            // What the carrier charged for each coverage belongs to the old term.
            coverages: unpricedCoverages(contents.coverages),
            ...terms,
            accountId: policy.data.accountId,
            // Someone who left keeps what they sold, not what renews.
            ...(policy.data.producerId &&
              !memberIds.has(policy.data.producerId) &&
              !("producerId" in terms) && {
                producerId: await currentProducer(policy.data.accountId),
              }),
            previousPolicyId: policy.id,
            nonrenewal: null,
            status: "draft",
            cancellationDate: null,
            cancellationReason: "",
            reinstatements: [],
            sourceDocumentId: null,
            sourceReference: "",
          });
          if (next.effectiveDate < policy.data.expirationDate)
            throw new AmsError(
              422,
              "overlapping_terms",
              "The next term cannot start before the current term expires.",
            );
          if (evidence === undefined) await save("policies", next);
          else {
            const { sourceReference } = parseAms(
              z.object({ sourceReference: text }).strict(),
              evidence,
            );
            await issued(
              await save("policies", {
                ...next,
                status: "active",
                sourceReference,
              }),
            );
          }
        }
      } else if (
        command.action.startsWith("policyChange.") &&
        original?.kind === "policychanges"
      ) {
        const scheduled = original as AmsRecord<"policychanges">;
        if (scheduled.data.status !== "scheduled")
          throw new AmsError(
            409,
            "policy_change_closed",
            "This scheduled change has already been resolved.",
          );
        const policy = await requireRecord("policies", scheduled.data.policyId);
        if (command.action === "policyChange.withdraw") {
          parseAms(z.object({}).strict(), command.data);
          reason();
          await save(
            "policychanges",
            { ...scheduled.data, status: "withdrawn" },
            scheduled,
          );
          const linked = await scheduleResult(servicing, policy, scheduled);
          if (linked) await save("services", linked.data, linked.service);
        } else {
          if (policy.data.status !== "active")
            throw new AmsError(
              409,
              "invalid_policy_state",
              "Review the issued policy before applying this endorsement.",
            );
          if (command.action === "policyChange.review") {
            const input = parseAms(
              z
                .object({
                  policyVersion: z.string(),
                  reviewed: z.literal(true),
                })
                .strict(),
              command.data,
            );
            if (input.policyVersion !== policy.version)
              throw new AmsError(
                409,
                "stale_policy_change",
                "The policy changed since you reviewed it. Refresh and review again.",
              );
            reason();
            await save(
              "policychanges",
              { ...scheduled.data, baseVersion: policy.version },
              scheduled,
            );
          } else if (command.action === "policyChange.apply") {
            parseAms(z.object({}).strict(), command.data);
            const change = scheduled.data.change;
            if (change.effectiveDate > businessDate)
              throw new AmsError(
                422,
                "change_not_due",
                "This endorsement is not effective yet.",
              );
            if (scheduled.data.baseVersion !== policy.version)
              throw new AmsError(
                409,
                "stale_policy_change",
                "The policy changed after scheduling. Review it against the current policy before applying.",
              );
            if (
              change.effectiveDate < policy.data.effectiveDate ||
              change.effectiveDate >= policy.data.expirationDate
            )
              throw new AmsError(
                422,
                "date_outside_term",
                "The endorsement date must fall within the term.",
              );
            if (
              amsPolicyStatusAt(policy.data, change.effectiveDate) ===
              "cancelled"
            )
              throw new AmsError(
                422,
                "change_during_cancellation",
                "The endorsement date falls within a recorded cancellation. Review the carrier evidence first.",
              );
            reason();
            const endorsed = await save(
              "policies",
              {
                ...policy.data,
                ...endorsedContents(change),
                premiumCents:
                  policy.data.premiumCents + change.premiumDeltaCents,
                sourceReference: change.sourceReference,
                sourceDocumentId:
                  change.sourceDocumentId ?? policy.data.sourceDocumentId,
                notes: change.notes ?? policy.data.notes,
              },
              policy,
            );
            const linked = await scheduleResult(
              servicing,
              policy,
              scheduled,
              endorsed.revision,
            );
            if (linked) await save("services", linked.data, linked.service);
            await expectedCommission(
              policy,
              change.premiumDeltaCents,
              change.effectiveDate,
              "endorsement",
            );
            await save(
              "policychanges",
              {
                ...scheduled.data,
                status: "applied",
                appliedAt: now,
                appliedBy: actor.userId,
              },
              scheduled,
            );
          }
        }
      } else if (
        command.action === "opportunity.prepare" &&
        original?.kind === "opportunities"
      ) {
        const deal = original as AmsRecord<"opportunities">;
        const account = await canonicalAccount(deal.data.accountId);
        const document = parseAms(
          AMS_DATA_SCHEMAS.documents,
          command.data.document,
        );
        const output = document.submissionOutput;
        if (output?.type !== "form") await requireRenewalReview(tx, deal.data);
        if (
          deal.data.closedAt ||
          !output ||
          output.opportunityId !== deal.id ||
          output.sourceRevision !== deal.revision ||
          document.accountId !== account.id ||
          account.version !== command.data.accountVersion ||
          (workspace?.version ?? null) !== command.data.workspaceVersion
        )
          throw new AmsError(
            409,
            "stale_record",
            "Review the current account and opportunity again.",
          );
        const stay = verified.staySource;
        if (stay) {
          const source = await tx.get(stay.kind, stay.id);
          if (
            !source ||
            source.archivedAt ||
            source.version !== stay.version ||
            (await tx.accountEpoch(account.id)) !== stay.accountEpoch
          )
            throw new AmsError(
              409,
              "review_changed",
              "The renewal changed during preparation. Review the latest comparison.",
            );
        }
        if (output.form)
          activeApplication(
            await requireRecord("applicationtemplates", output.form.templateId),
            output.form,
          );
        // Recheck the selected, immutable documents inside the write transaction.
        for (const id of output.attachmentIds) {
          const file = await requireRecord("documents", id);
          const attached = file.data.submissionOutput;
          if (attached?.form)
            activeApplication(
              await requireRecord(
                "applicationtemplates",
                attached.form.templateId,
              ),
              attached.form,
            );
          if (
            (attached
              ? !attached.form || attached.opportunityId !== deal.id
              : !deal.data.documentIds.includes(id)) ||
            !(await sameAccount(file.data.accountId, account.id))
          )
            throw new AmsError(
              409,
              "stale_record",
              "Review the attached files again.",
            );
        }
        await save("documents", document);
      } else if (download && original?.kind === "opportunities") {
        const deal = original as AmsRecord<"opportunities">;
        const account = await canonicalAccount(deal.data.accountId);
        const result = await reviewDownload(
          servicing,
          deal,
          download.input,
          download.number,
          account.data.legalName || account.data.name,
        );
        const checked = await save(
          "downloadreviews",
          result.review,
          result.previous ?? undefined,
          { id: result.id },
        );
        await save(
          "opportunities",
          { ...deal.data, binding: result.binding },
          deal,
        );
        await syncCarrierWork(work, save, checked, result.assignment);
      } else if (
        command.action === "opportunity.binding" &&
        original?.kind === "opportunities"
      ) {
        const deal = original as AmsRecord<"opportunities">;
        const account = await canonicalAccount(deal.data.accountId);
        const input = parseAms(AmsBindingActionSchema, command.data);
        if (["select", "request", "reconcile"].includes(input.type))
          await requireRenewalReview(tx, deal.data);
        if (input.type === "reconcile" && input.issued) {
          const policy = await addIssued(
            {
              ...input.issued,
              producerId: input.issued.producerId ?? deal.data.producerId,
            },
            deal.data.accountId,
            deal.data.renewal?.policyId,
          );
          input.policyId = policy.id;
          input.policyVersion = policy.version;
        }
        const next = await applyBinding(deal, input, {
          tx,
          selectedPrice,
          today: businessDate,
          timeZone: workspace?.data.timeZone ?? timeZone,
          canonicalAccount,
          applicant: account.data.legalName || account.data.name,
          by: actor.userId,
          at: now,
          sameAccount,
        });
        await save("opportunities", next, deal);
      } else if (
        command.action === "opportunity.market" &&
        original?.kind === "opportunities"
      ) {
        const deal = original as AmsRecord<"opportunities">;
        const action = parseAms(AmsMarketActionSchema, command.data);
        if (action.type === "submission")
          await requireRenewalReview(tx, deal.data);
        const activityId = createId();
        const next = recordMarketActivity(
          deal,
          action,
          activityId,
          businessDate,
        );
        const packet =
          action.type === "submission" && action.packetId
            ? await verifyMarketPacket(
                tx,
                deal,
                action,
                await requireRecord("documents", action.packetId),
                workspace?.data.timeZone ?? timeZone,
                sameAccount,
              )
            : null;
        const updated = await save("opportunities", next, deal);
        await save(
          "marketactivities",
          {
            accountId: deal.data.accountId,
            opportunityId: deal.id,
            opportunityRevision: updated.revision,
            carrier: next.markets.find((m) => m.id === action.marketId)!
              .carrier,
            action,
            ...(packet && { packet }),
          },
          undefined,
          { id: activityId },
        );
      } else if (
        command.action === "opportunity.close" &&
        original?.kind === "opportunities"
      ) {
        const deal = original as AmsRecord<"opportunities">;
        if (deal.data.closedAt)
          throw new AmsError(
            409,
            "opportunity_closed",
            "This opportunity already has an outcome.",
          );
        const outcome = parseAms(closeOpportunity, command.data);
        if (outcome.stage === "won")
          await requireDownloadClearance(
            servicing,
            await requireRecord("policies", outcome.policyId),
            deal,
          );
        const outcomeReason = reason();
        const changes =
          outcome.stage === "lost"
            ? followUpChanges(
                deal.data,
                outcome.followUp,
                businessDate,
                deal.data.producerId,
              )
            : null;
        const task = changes
          ? await save("tasks", {
              accountId: deal.data.accountId,
              ...changes,
              followUp: { reminderDaysBefore: 0 },
            })
          : null;
        await save(
          "opportunities",
          {
            ...deal.data,
            ...outcome,
            outcomeReason,
            closedAt: now,
            followUpTaskId: task?.id ?? null,
          },
          deal,
        );
      } else if (
        command.action === "opportunity.sell" &&
        original?.kind === "opportunities"
      ) {
        const deal = original as AmsRecord<"opportunities">;
        const sale = parseAms(AmsSaleSchema, command.data);
        checkSale(deal.data, sale.marketId);
        const policy = await addIssued(
          {
            ...sale.policy,
            producerId: sale.policy.producerId ?? deal.data.producerId,
          },
          deal.data.accountId,
        );
        await save(
          "opportunities",
          {
            ...deal.data,
            stage: "won",
            policyId: policy.id,
            closedAt: now,
            outcomeReason:
              command.reason ||
              `Issued by ${policy.data.carrier} as ${policy.data.number}.`,
          },
          deal,
        );
      } else if (
        command.action === "opportunity.reschedule" &&
        original?.kind === "opportunities"
      ) {
        const deal = original as AmsRecord<"opportunities">;
        if (
          deal.data.stage !== "lost" ||
          !deal.data.followUpTaskId ||
          deal.data.followUp?.mode === "do_not_contact"
        )
          throw new AmsError(
            409,
            "no_follow_up",
            "This opportunity has no active follow-up.",
          );
        reason();
        const input = parseAms(rescheduleOpportunity, command.data);
        const task = await requireRecord("tasks", deal.data.followUpTaskId);
        if (task.version !== input.taskVersion)
          throw new AmsError(
            409,
            "stale_record",
            "Refresh the follow-up task and review its current schedule.",
          );
        if (task.data.status === "done" || task.data.followUp.repeatEveryDays)
          throw new AmsError(
            409,
            "task_changed",
            "Review the completed or recurring task in Tasks.",
          );
        if (
          !members.some(
            (m) =>
              m.id === input.ownerId &&
              m.active &&
              amsCanWrite(m.role, "tasks"),
          )
        )
          throw new AmsError(
            422,
            "invalid_owner",
            "Choose an active task owner.",
          );
        const changes = followUpChanges(
          deal.data,
          input.followUp,
          businessDate,
          input.ownerId,
        );
        await save(
          "tasks",
          {
            ...task.data,
            ...(changes
              ? { ownerId: changes.ownerId, dueDate: changes.dueDate }
              : {
                  ownerId: input.ownerId,
                  status: "done",
                  completedAt: now,
                  completedBy: actor.userId,
                  // A later task reopen must not restart an opted-out reminder.
                  followUp: AmsTaskFollowUpSchema.parse({}),
                }),
          },
          task,
        );
        await save(
          "opportunities",
          { ...deal.data, followUp: input.followUp },
          deal,
        );
      } else if (
        command.action === "renewal.checkIn" && original?.kind === "renewals"
      ) {
        const renewal = original as AmsRecord<"renewals">;
        const answers = parseAms(AmsRenewalCheckInSchema, command.data);
        if (nonterminalRenewals.has(renewal.data.stage) && answers.spreadsheet !== "unknown")
          throw new AmsError(422, "renewal_open", "Record spreadsheet use after closing the renewal.");
        await save("renewals", {
          ...renewal.data,
          checkIn: { ...answers, by: actor.userId, at: now },
        }, renewal);
      } else if (
        command.action === "renewal.review" &&
        (original?.kind === "renewals" || original?.kind === "policies")
      ) {
        await reviewPremium(
          servicing, save, original as AmsRecord<"renewals"> | AmsRecord<"policies">,
          parseAms(AmsPremiumReviewSchema, command.data), reason(), createId,
        );
      } else if (
        command.action === "renewal.market" &&
        original?.kind === "renewals"
      ) {
        const renewal = original as AmsRecord<"renewals">;
        const result = await marketRenewal(
          servicing,
          renewal,
          parseAms(AmsRenewalMarketingSchema, command.data),
          command.reason,
          createId,
        );
        if (result.deal)
          await save("opportunities", result.deal.data, result.deal.previous, {
            id: result.deal.id,
          });
        if (result.draft)
          await save("policies", result.draft.data, undefined, {
            id: result.draft.id,
          });
        const d = renewal.data;
        if (!nonterminalRenewals.has(result.renewal.stage))
          await completeReviewTask(servicing, save, renewal);
        else if (d.premiumReview && d.premiumReview.status !== "reviewed") {
          result.renewal.nextAction = d.nextAction;
          result.renewal.followUpDate = d.followUpDate;
          result.renewal.waitingOn = d.waitingOn;
        }
        await save("renewals", result.renewal, renewal);
      } else if (
        command.action === "renewal.close" &&
        original?.kind === "renewals"
      ) {
        const renewal = original as AmsRecord<"renewals">;
        if (!nonterminalRenewals.has(renewal.data.stage))
          throw new AmsError(
            409,
            "renewal_closed",
            "This renewal already has an outcome.",
          );
        const { policies, ...outcome } = parseAms(
          z
            .object({
              stage: z.enum(["renewed", "partial", "lost"]),
              replacementPolicyIds: z
                .array(AmsId)
                .max(100)
                .default([])
                .transform((ids) => [...new Set(ids)]),
              /** The policies and next terms as this person had them on screen. */
              policies: z
                .array(
                  z
                    .object({
                      id: AmsId,
                      version: z.string().regex(/^[a-f0-9]{64}$/),
                    })
                    .strict(),
                )
                .max(200)
                .default([]),
            })
            .strict(),
          command.data,
        );
        reason();
        for (const { id, version } of policies) {
          const policy = await requireRecord("policies", id, true);
          if (policy.version !== version)
            throw new AmsError(
              409,
              "stale_record",
              `${policy.data.number} was changed after you opened this. Reload, then check the policy before you decide.`,
            );
        }
        if (outcome.stage === "lost" && outcome.replacementPolicyIds.length)
          throw new AmsError(
            422,
            "invalid_renewal",
            "A renewal with a replacement term is renewed or partially renewed.",
          );
        if (outcome.stage !== "lost") {
          if (!outcome.replacementPolicyIds.length)
            throw new AmsError(
              422,
              "replacement_required",
              "Select the issued replacement policy terms.",
            );
          const replacements = await Promise.all(
            outcome.replacementPolicyIds.map((id) =>
              requireRecord("policies", id),
            ),
          );
          for (const policy of replacements)
            if (
              !(await sameAccount(
                policy.data.accountId,
                renewal.data.accountId,
              ))
            )
              throw new AmsError(
                422,
                "account_mismatch",
                "Replacement terms must belong to this account.",
              );
          const expiring = await nextTermsOf(
            renewals,
            await Promise.all(
              [...new Set(renewal.data.policyIds)].map((id) =>
                requireRecord("policies", id, true),
              ),
            ),
          );
          const { stage, replacementPolicyIds } = outcome;
          // A next term belongs to one policy, so none of them counts for two.
          const chosen = expiring.map(({ next }) =>
            next.filter(
              ({ id, data }) =>
                data.status === "active" && replacementPolicyIds.includes(id),
            ),
          );
          const other = replacements.find(
            ({ id }) => !chosen.flat().some((next) => next.id === id),
          );
          const renewed = chosen.filter((terms) => terms.length).length;
          const all = renewed === expiring.length;
          if (other || (stage === "renewed" ? !all : all)) {
            const unclear = expiring.find(
              ({ policy, contested }) =>
                contested && (!other || isNextTerm(other, policy)),
            );
            const rule =
              "A next term is active and linked to the policy. If none is linked, it is the one with the same carrier, line and number that starts the day the policy ends.";
            throw new AmsError(
              422,
              "replacement_required",
              unclear
                ? unclearNext(unclear.policy)
                : other
                  ? `${other.data.number} is not the next term of a policy on this renewal. ${rule}`
                  : stage === "partial"
                    ? "Every policy on this renewal has a next term here, so choose renewed. Partial leaves out at least one that was not renewed."
                    : `Each policy on this renewal needs a next term of its own. ${rule}${
                        expiring.length > 1
                          ? " Choose partial when only some were renewed."
                          : ""
                      }`,
            );
          }
        }
        await completeReviewTask(servicing, save, renewal);
        await save(
          "renewals",
          { ...renewal.data, ...outcome, outcomeReason: command.reason,
            followUpDate: null, nextAction: "", waitingOn: "" },
          renewal,
        );
      } else if (
        command.action === "task.followUp" &&
        original?.kind === "tasks"
      ) {
        const task = original as AmsRecord<"tasks">;
        if (task.data.status === "done")
          throw new AmsError(
            409,
            "task_completed",
            "Change follow-ups on an open task.",
          );
        const followUp = parseAms(AmsTaskFollowUpSchema, command.data);
        if (followUp.repeatUntil && followUp.repeatUntil < task.data.dueDate)
          throw new AmsError(
            422,
            "invalid_repeat_end",
            "The repeat end date must be on or after the task due date.",
          );
        await save("tasks", { ...task.data, followUp }, task);
      } else if (
        command.action.startsWith("reminder.") &&
        original?.kind === "reminders"
      ) {
        const reminder = original as AmsRecord<"reminders">;
        const task = await tx.get("tasks", reminder.data.taskId);
        const account = task?.data.accountId
          ? await tx.get("accounts", task.data.accountId)
          : null;
        const root = account?.data.consolidation
          ? await tx.get("accounts", account.data.consolidation.targetId)
          : account;
        const current =
          task &&
          !task.archivedAt &&
          task.data.status !== "done" &&
          task.data.reminderGeneration === reminder.data.generation &&
          (!task.data.accountId || (root && !root.archivedAt));
        if (command.action === "reminder.deliver") {
          if (
            reminder.data.status !== "scheduled" ||
            reminder.data.dueDate > businessDate
          )
            throw new AmsError(
              409,
              "not_due",
              "This reminder is not due for processing.",
            );
          const member = members.find(
            (m) => m.id === reminder.data.ownerId && m.active,
          );
          const allowed =
            member &&
            (reminder.data.type !== "escalation" ||
              ["admin", "manager"].includes(member.role));
          await save(
            "reminders",
            {
              ...reminder.data,
              queueKey: null,
              status: !current ? "cancelled" : allowed ? "ready" : "blocked",
              deliveredAt: current && allowed ? now : null,
              detail: !current
                ? "The task is no longer active on this schedule."
                : !allowed
                  ? "The recipient is inactive or no longer holds the required role. Review task ownership."
                  : "Available in the agency work queue.",
            },
            reminder,
          );
        } else {
          if (
            actor.userId !== reminder.data.ownerId &&
            !["admin", "manager"].includes(actor.role)
          )
            throw new AmsError(
              403,
              "recipient_required",
              "Only the recipient or an agency manager can change this reminder.",
            );
          if (!current)
            throw new AmsError(
              409,
              "task_changed",
              "This task changed or is complete. Refresh the work queue.",
            );
          if (
            command.action === "reminder.dismiss" &&
            reminder.data.status === "ready"
          )
            await save(
              "reminders",
              {
                ...reminder.data,
                status: "dismissed",
                dismissedAt: now,
                dismissedBy: actor.userId,
                queueKey: null,
              },
              reminder,
            );
          else if (
            command.action === "reminder.snooze" &&
            reminder.data.status === "ready"
          ) {
            const { dueDate } = parseAms(
              z.object({ dueDate: AmsDate }).strict(),
              command.data,
            );
            if (
              dueDate <= businessDate ||
              dueDate > calendarDays(businessDate, 365)
            )
              throw new AmsError(
                422,
                "invalid_snooze",
                "Choose a future date within one year. The task due date stays unchanged.",
              );
            await save(
              "reminders",
              {
                ...reminder.data,
                status: "scheduled",
                dueDate,
                queueKey: `${dueDate}:${reminder.id}`,
                detail: `Snoozed by ${actor.name}.`,
              },
              reminder,
            );
          } else if (
            command.action === "reminder.retry" &&
            reminder.data.status === "blocked" &&
            ["admin", "manager"].includes(actor.role)
          )
            await save(
              "reminders",
              {
                ...reminder.data,
                status: "scheduled",
                dueDate: businessDate,
                queueKey: `${businessDate}:${reminder.id}`,
                detail: "Manager requested another recipient check.",
              },
              reminder,
            );
          else
            throw new AmsError(
              409,
              "invalid_reminder_state",
              "Refresh the reminder before changing it.",
            );
        }
      } else if (
        (command.action === "task.complete" ||
          command.action === "task.reopen") &&
        original?.kind === "tasks"
      ) {
        const task = original as AmsRecord<"tasks">;
        if (command.action === "task.reopen") {
          reason();
          if (task.data.nextTaskId)
            throw new AmsError(
              409,
              "recurring_successor_exists",
              "A follow-up task already exists. Work from that task; reopening would duplicate the series.",
            );
        } else if (task.data.status === "done")
          throw new AmsError(
            409,
            "task_completed",
            "This task is already complete.",
          );
        let nextTaskId = task.data.nextTaskId;
        if (
          command.action === "task.complete" &&
          task.data.followUp.repeatEveryDays
        ) {
          const dueDate = nextTaskDate(
            task.data.dueDate,
            businessDate,
            task.data.followUp.repeatEveryDays,
          );
          if (
            !task.data.followUp.repeatUntil ||
            dueDate <= task.data.followUp.repeatUntil
          ) {
            const next = await save("tasks", {
              ...task.data,
              documentIds: [],
              dueDate,
              status: "open",
              completedAt: null,
              completedBy: null,
              previousTaskId: task.id,
              nextTaskId: null,
              workflow: null,
              importOrigin: null,
              reminderGeneration: 0,
            });
            nextTaskId = next.id;
          }
        }
        await save(
          "tasks",
          {
            ...task.data,
            nextTaskId,
            status: command.action === "task.complete" ? "done" : "open",
            completedAt: command.action === "task.complete" ? now : null,
            completedBy:
              command.action === "task.complete" ? actor.userId : null,
          },
          task,
        );
      } else if (
        command.action === "service.complete" &&
        original?.kind === "services"
      ) {
        const service = original as AmsRecord<"services">;
        if (service.data.status === "completed")
          throw new AmsError(
            409,
            "service_completed",
            "This request is already completed. Create a follow-up request to preserve its resolution.",
          );
        const resolution = parseAms(
          z.object({ resolution: text }).strict(),
          command.data,
        );
        await save(
          "services",
          { ...service.data, ...resolution, status: "completed" },
          service,
        );
      } else if (
        (command.action === "template.approve" ||
          command.action === "template.revoke") &&
        original?.kind === "applicationtemplates"
      ) {
        const template = original as AmsRecord<"applicationtemplates">;
        if (template.data.revokedAt)
          throw new AmsError(
            409,
            "template_revoked",
            "This edition is already revoked.",
          );
        if (command.action === "template.revoke") {
          await save(
            "applicationtemplates",
            { ...template.data, revokedAt: now, revocationReason: reason() },
            template,
          );
        } else {
          if (template.data.approval)
            throw new AmsError(
              409,
              "template_approved",
              "Upload a new blank to replace an approved mapping.",
            );
          const approval = parseAms(applicationApproval, command.data);
          const issue = checkMapping(template.data, approval.mapping);
          if (issue) throw new AmsError(422, "invalid_mapping", issue);
          await save(
            "applicationtemplates",
            {
              ...template.data,
              approval: { ...approval, at: now, by: actor.userId },
            },
            template,
          );
        }
      } else if (
        command.action === "template.map" &&
        original?.kind === "certificatetemplates"
      ) {
        const template = original as AmsRecord<"certificatetemplates">;
        const { mapping } = parseAms(
          z.object({ mapping: AmsCertificateMappingSchema }).strict(),
          command.data,
        );
        const { fields, revokedAt } = template.data;
        if (revokedAt)
          throw new AmsError(
            409,
            "template_revoked",
            "This template has already been revoked.",
          );
        if (mapping.length !== fields.length)
          throw new AmsError(
            422,
            "invalid_mapping",
            "Review every field in this edition.",
          );
        if (
          fields.some(
            ({ type }, index) =>
              type === "checkbox" && mapping[index] !== "manual",
          )
        )
          throw new AmsError(
            422,
            "invalid_mapping",
            "Checkboxes are always marked by a person.",
          );
        await save(
          "certificatetemplates",
          { ...template.data, mapping },
          template,
        );
      } else if (
        command.action === "template.revoke" &&
        original?.kind === "certificatetemplates"
      ) {
        const template = original as AmsRecord<"certificatetemplates">;
        if (template.data.revokedAt)
          throw new AmsError(
            409,
            "template_revoked",
            "This template has already been revoked.",
          );
        await save(
          "certificatetemplates",
          { ...template.data, revokedAt: now, revocationReason: reason() },
          template,
        );
      } else if (
        command.action === "certificate.deliver" &&
        original?.kind === "certificates"
      ) {
        const certificate = original as AmsRecord<"certificates">;
        if (
          certificate.data.status !== "issued" ||
          !certificate.data.documentId
        )
          throw new AmsError(
            409,
            "certificate_not_issued",
            "Issue and review this certificate before recording delivery.",
          );
        const input = parseAms(
          AmsCertificateDeliverySchema.pick({
            recipient: true,
            method: true,
            deliveredAt: true,
            evidence: true,
          })
            .extend({
              confirmed: z.literal(true),
              completeService: z.boolean().default(false),
              serviceVersion: z.string().optional(),
            })
            .strict(),
          command.data,
        );
        if (
          Date.parse(input.deliveredAt) > Date.parse(now) ||
          // The staff input records seconds, while issuance records milliseconds.
          Date.parse(input.deliveredAt) <
            Math.floor(Date.parse(certificate.data.issuedAt!) / 1000) * 1000
        )
          throw new AmsError(
            422,
            "invalid_delivery_date",
            "Delivery must be between issuance and now.",
          );
        if (
          input.method === "email" &&
          !z.string().email().safeParse(input.recipient).success
        )
          throw new AmsError(
            422,
            "invalid_recipient",
            "Enter the recipient's email address.",
          );
        const document = await requireRecord(
          "documents",
          certificate.data.documentId,
        );
        const {
          confirmed: _confirmed,
          completeService,
          serviceVersion,
          ...delivery
        } = input;
        await save(
          "certificates",
          {
            ...certificate.data,
            deliveries: [
              ...certificate.data.deliveries,
              {
                ...delivery,
                id: command.id,
                documentId: document.id,
                documentSha256: document.data.sha256,
                recordedAt: now,
                recordedBy: actor.userId,
              },
            ],
          },
          certificate,
        );
        if (completeService) {
          if (!certificate.data.serviceId)
            throw new AmsError(
              422,
              "service_required",
              "This certificate is not linked to a service request.",
            );
          const request = await requireRecord(
            "services",
            certificate.data.serviceId,
          );
          if (
            !serviceVersion ||
            request.version !== serviceVersion ||
            request.data.status === "completed"
          )
            throw new AmsError(
              409,
              "stale_service",
              "The service request changed or is already complete. Refresh before closing it.",
            );
          await save(
            "services",
            {
              ...request.data,
              status: "completed",
              resolution: `Certificate ${certificate.id}: external ${delivery.method} delivery to ${delivery.recipient}. Evidence: ${delivery.evidence}`,
              documentIds: [
                ...new Set([...request.data.documentIds, document.id]),
              ],
            },
            request,
          );
        }
      } else if (
        command.action === "certificate.reissue" &&
        original?.kind === "certificates"
      ) {
        const certificate = original as AmsRecord<"certificates">;
        if (!["issued", "void"].includes(certificate.data.status))
          throw new AmsError(
            409,
            "certificate_not_final",
            "Finish the existing request before creating a reissue.",
          );
        const input = parseAms(
          z
            .object({
              policyIds: z.array(AmsId).min(1).max(25),
              requestedDate: AmsDate,
            })
            .strict(),
          command.data,
        );
        await save("certificates", {
          accountId: certificate.data.accountId,
          holderId: certificate.data.holderId,
          holderName: certificate.data.holderName,
          holderAddress: certificate.data.holderAddress,
          holderEmail: certificate.data.holderEmail,
          description: certificate.data.description,
          ownerId: certificate.data.ownerId,
          ...input,
          previousCertificateId: certificate.id,
          reissueReason: reason(),
        });
      } else if (
        command.action === "certificate.prepare" &&
        original?.kind === "certificates"
      ) {
        const certificate = original as AmsRecord<"certificates">;
        if (!["requested", "review"].includes(certificate.data.status))
          throw new AmsError(
            409,
            "certificate_finalized",
            "This certificate is already finalized.",
          );
        const input = parseAms(
          z
            .object({
              documentId: AmsId,
              preparation: AmsCertificatePreparationSchema,
            })
            .strict(),
          command.data,
        );
        await approvePreparation(input.preparation);
        const document = await requireRecord("documents", input.documentId);
        if (
          !(await sameAccount(
            document.data.accountId,
            certificate.data.accountId,
          )) ||
          document.data.category !== "certificate" ||
          document.data.mediaType !== "application/pdf"
        )
          throw new AmsError(
            422,
            "certificate_document_required",
            "Choose a certificate PDF belonging to this account.",
          );
        const account = await requireRecord(
          "accounts",
          certificate.data.accountId,
        );
        const policies = await Promise.all(
          certificate.data.policyIds.map((id) => requireRecord("policies", id)),
        );
        if (
          account.version !== input.preparation.accountVersion ||
          input.preparation.policyVersions.length !== policies.length ||
          new Set(input.preparation.policyVersions.map((p) => p.id)).size !==
            policies.length ||
          policies.some(
            (policy) =>
              !input.preparation.policyVersions.some(
                (p) => p.id === policy.id && p.version === policy.version,
              ),
          )
        )
          throw new AmsError(
            409,
            "certificate_sources_changed",
            "Account or policy details changed. Refresh and prepare a new certificate before saving.",
          );
        await save(
          "certificates",
          { ...certificate.data, ...input, status: "review" },
          certificate,
        );
      } else if (
        command.action === "certificate.issue" &&
        original?.kind === "certificates"
      ) {
        const certificate = original as AmsRecord<"certificates">;
        if (!["requested", "review"].includes(certificate.data.status))
          throw new AmsError(
            409,
            "certificate_finalized",
            "This certificate request is already finalized.",
          );
        const input = parseAms(
          z.object({ documentId: AmsId, reviewed: z.literal(true) }).strict(),
          command.data,
        );
        const document = await requireRecord("documents", input.documentId);
        if (
          !(await sameAccount(
            document.data.accountId,
            certificate.data.accountId,
          )) ||
          document.data.mediaType !== "application/pdf" ||
          document.data.category !== "certificate"
        )
          throw new AmsError(
            422,
            "certificate_document_required",
            "Attach the reviewed certificate PDF from your authorized form workflow.",
          );
        const policies = await Promise.all(
          certificate.data.policyIds.map((id) => requireRecord("policies", id)),
        );
        const preparation = certificate.data.preparation;
        if (preparation) {
          await approvePreparation(preparation);
          const account = await requireRecord(
            "accounts",
            certificate.data.accountId,
          );
          if (
            input.documentId !== certificate.data.documentId ||
            account.version !== preparation.accountVersion ||
            policies.some(
              (policy) =>
                !preparation.policyVersions.some(
                  (p) => p.id === policy.id && p.version === policy.version,
                ),
            )
          )
            throw new AmsError(
              409,
              "certificate_sources_changed",
              "The prepared PDF no longer matches the account or policy versions. Prepare and review a new certificate.",
            );
        }
        for (const policy of policies)
          if (
            !(await sameAccount(
              policy.data.accountId,
              certificate.data.accountId,
            )) ||
            amsPolicyStatusAt(policy.data, businessDate) !== "active"
          )
            throw new AmsError(
              422,
              "policy_not_active",
              "Review the policy terms before recording this certificate as issued.",
            );
        await save(
          "certificates",
          {
            ...certificate.data,
            documentId: input.documentId,
            status: "issued",
            issuedAt: now,
            issuedBy: actor.userId,
            policySnapshots: policies.map((policy) => ({
              id: policy.id,
              version: policy.version,
              data: policy.data,
            })),
          },
          certificate,
        );
      } else if (
        command.action === "certificate.void" &&
        original?.kind === "certificates"
      ) {
        const certificate = original as AmsRecord<"certificates">;
        if (certificate.data.status !== "issued")
          throw new AmsError(
            409,
            "certificate_not_issued",
            "Only an issued certificate can be voided.",
          );
        await save(
          "certificates",
          { ...certificate.data, status: "void", voidReason: reason() },
          certificate,
        );
      } else if (
        original?.kind === "invoices" &&
        ["invoice.post", "invoice.void", "payment.record"].includes(command.action)
      ) {
        const invoice = original as AmsRecord<"invoices">;
        if (command.action === "invoice.post")
          await postInvoice(books, invoice, command.data);
        else if (command.action === "invoice.void")
          await voidInvoice(books, invoice, command.data);
        else await recordPayment(books, invoice, command.data);
      } else if (command.action === "payment.recordMany" && command.kind === "payments")
        await recordPayments(books, command.data);
      else if (
        command.action === "payment.reverse" &&
        original?.kind === "payments"
      )
        await reversePayment(
          books,
          original as AmsRecord<"payments">,
          command.data,
        );
      else if (
        command.action === "journal.reverseCommission" &&
        original?.kind === "journals"
      )
        await reverseReceipt(
          books,
          original as AmsRecord<"journals">,
          command.data,
        );
      else if (
        command.action === "statement.match" &&
        original?.kind === "statements"
      )
        await matchStatement(
          books,
          original as AmsRecord<"statements">,
          command.data,
        );
      else if (
        command.action === "statement.post" &&
        original?.kind === "statements"
      )
        await postStatement(
          books,
          original as AmsRecord<"statements">,
          command.data,
        );
      else if (
        command.action === "commission.receive" &&
        original?.kind === "commissions"
      )
        await receive(books, original as AmsRecord<"commissions">, command.data);
      else if (
        command.action === "commission.settle" &&
        original?.kind === "commissions"
      )
        await settleCommission(
          books,
          original as AmsRecord<"commissions">,
          command.data,
        );
      else if (
        command.action === "commission.adjust" &&
        original?.kind === "commissions"
      )
        await adjustCommission(
          books,
          original as AmsRecord<"commissions">,
          command.data,
        );
      else if (
        (command.action === "commission.allocate" &&
          original?.kind === "commissions") ||
        (command.action === "invoice.allocate" && original?.kind === "invoices")
      )
        await allocate(
          books,
          original as AmsRecord<"commissions"> | AmsRecord<"invoices">,
          command.data,
        );
      else if (
        command.action === "producerpay.approve" &&
        command.kind === "producerpay"
      )
        await approvePay(books, command.data);
      else if (
        (command.action === "producerpay.pay" ||
          command.action === "producerpay.void") &&
        original?.kind === "producerpay"
      )
        await (command.action === "producerpay.pay"
          ? payStatement
          : voidStatement)(
          books,
          original as AmsRecord<"producerpay">,
          command.data,
        );
      else if (
        command.action.startsWith("accounting.") &&
        command.kind === "accounting"
      )
        await changeAccounting(
          books,
          command.action,
          original as AmsRecord<"accounting"> | null,
          command.data,
        );
      else if (
        command.action === "suggestion.vote" &&
        original?.kind === "suggestions"
      ) {
        const suggestion = original as AmsRecord<"suggestions">;
        const { support } = parseAms(
          z.object({ support: z.boolean() }).strict(),
          command.data,
        );
        if (suggestion.data.votes.includes(actor.userId) === support)
          throw new AmsError(
            409,
            "vote_unchanged",
            support
              ? "You already support this suggestion."
              : "You have not supported this suggestion.",
          );
        const others = suggestion.data.votes.filter(
          (id) => id !== actor.userId,
        );
        await save(
          "suggestions",
          {
            ...suggestion.data,
            votes: support ? [...others, actor.userId] : others,
          },
          suggestion,
        );
      } else if (
        command.action === "suggestion.respond" &&
        original?.kind === "suggestions"
      ) {
        if (!["admin", "manager"].includes(actor.role))
          throw new AmsError(
            403,
            "manager_required",
            "An agency administrator or manager updates suggestion status.",
          );
        const suggestion = original as AmsRecord<"suggestions">;
        const input = parseAms(
          AmsSuggestionSchema.pick({ status: true, response: true })
            .required()
            .strict(),
          command.data,
        );
        await save("suggestions", { ...suggestion.data, ...input }, suggestion);
      } else if (
        (command.action === "form.publish" || command.action === "form.pause") &&
        original?.kind === "forms"
      ) {
        const form = original as AmsRecord<"forms">;
        // A form outlives the person it was assigned to; never block on that here.
        const ownerId =
          form.data.ownerId && memberIds.has(form.data.ownerId)
            ? form.data.ownerId
            : null;
        if (command.action === "form.pause") {
          if (form.data.status !== "published")
            throw new AmsError(409, "form_not_published", "This form is not published.");
          await save("forms", { ...form.data, ownerId, status: "paused" }, form);
        } else {
          const { linkId } = parseAms(
            z.object({ linkId: AmsFormLinkId }).strict(),
            command.data,
          );
          if (form.data.status === "published")
            throw new AmsError(409, "form_published", "This form is already published.");
          if (form.data.linkId && form.data.linkId !== linkId)
            throw new AmsError(
              409,
              "link_assigned",
              "This form already has a link. Refresh and publish again.",
            );
          await save(
            "forms",
            {
              ...form.data,
              ownerId,
              status: "published",
              linkId,
              publishedAt: form.data.publishedAt ?? now,
            },
            form,
          );
        }
      } else if (
        command.action === "formSubmission.receive" &&
        original?.kind === "forms"
      ) {
        const form = original as AmsRecord<"forms">;
        if (form.data.status !== "published")
          throw new AmsError(
            409,
            "form_closed",
            "This form is not taking submissions.",
          );
        const { submissionId, promotionId, ...received } = parseAms(FormReceipt, command.data);
        if (promotionId) {
          if (!tx.consumeFormPromotion) throw new Error("Missing form promotion store.");
          await tx.consumeFormPromotion(promotionId, submissionId);
        }
        const canOwn = (id: string | null | undefined) =>
          Boolean(id) &&
          members.some(
            (member) =>
              member.id === id && member.active && amsCanWrite(member.role, "tasks"),
          );
        const ownerId =
          [form.data.ownerId, workspace?.data.defaultOwnerId].find(canOwn) ?? null;
        const { contact } = received;
        const task = await save("tasks", {
          accountId: null,
          title: `Review form submission: ${contact.businessName || contact.name}`.slice(0, 500),
          description: [
            `${contact.name} sent the form "${form.data.name}".`,
            received.lines.length
              ? `Coverage requested: ${received.lines.map((line) => line.label).join(", ")}.`
              : "",
            [contact.email, contact.phone].filter(Boolean).join(" · "),
            "Open Forms to read the answers and file them to an account.",
          ]
            .filter(Boolean)
            .join("\n"),
          ownerId,
          dueDate: calendarDays(businessDate, form.data.followUpDays),
        });
        await save(
          "formsubmissions",
          {
            ...received,
            formId: form.id,
            formName: form.data.name,
            formRevision: form.revision,
            taskId: task.id,
            submittedAt: now,
          },
          undefined,
          { id: submissionId },
        );
      } else if (
        command.action === "formSubmission.file" &&
        original?.kind === "formsubmissions"
      ) {
        const submission = original as AmsRecord<"formsubmissions">;
        if (submission.data.status !== "new")
          throw new AmsError(
            409,
            "submission_closed",
            "This submission was already filed or dismissed.",
          );
        if (
          !amsCanWrite(actor.role, "accounts") ||
          !amsCanWrite(actor.role, "documents")
        )
          throw new AmsError(
            403,
            "permission_denied",
            "Your role cannot file submissions to accounts.",
          );
        const filing = parseAms(AmsFormFilingSchema, command.data);
        const { contact, sections, files, formName } = submission.data;
        const mailing = submissionAddress(
          sections.find((section) => section.id === "contact")?.items[0],
        );
        // The account is saved first so the change history opens on it.
        const account = filing.accountId
          ? await canonicalAccount(filing.accountId)
          : await save("accounts", {
              name: filing.account!.name,
              type: filing.account!.type,
              status: "prospect",
              email: contact.email,
              phone: contact.phone,
              address: mailing,
              source: "Hosted form",
            });
        const accountId = account.id;
        if (filing.createContact)
          await save("contacts", {
            accountId,
            name: contact.name,
            email: contact.email,
            phone: contact.phone,
            primary: !filing.accountId,
            address: mailing,
          });
        if (filing.createExposures)
          for (const section of sections) {
            if (!section.exposure) continue;
            for (const [index, item] of section.items.entries()) {
              const address = submissionAddress(item);
              await save("exposures", {
                accountId,
                kind: section.exposure,
                name: (
                  item.title ||
                  address.line1 ||
                  `${section.title}${section.items.length > 1 ? ` ${index + 1}` : ""}`
                ).slice(0, 500),
                address,
                description: `From the form "${formName}".`,
                values: Object.fromEntries(
                  item.answers
                    .filter((answer) => answer.type !== "address")
                    .slice(0, 50)
                    .map((answer) => [
                      answer.label.slice(0, 100),
                      typeof answer.value === "boolean"
                        ? answer.value
                        : amsFormValueText(answer.value, answer.type).slice(0, 1000),
                    ]),
                ),
              });
            }
          }
        const filed: AmsData<"formsubmissions">["files"] = [];
        for (const file of files) {
          // The public endpoint verified these bytes and their fingerprint on receipt.
          const document = await save("documents", {
            accountId,
            policyId: null,
            name: file.name,
            mediaType: file.mediaType,
            bytes: file.bytes,
            sha256: file.sha256,
            storageKey: file.storageKey,
            category: "application",
            supersedesId: null,
            description: `${file.label}. From the form "${formName}".`,
          });
          filed.push({ ...file, documentId: document.id });
        }
        await save("notes", {
          accountId,
          policyId: null,
          body: submissionText(submission.data),
          category: "note",
          occurredAt: submission.data.submittedAt,
        });
        const task = submission.data.taskId
          ? await tx.get("tasks", submission.data.taskId)
          : null;
        // A follow-up outlives the person it was given to: whoever files it takes it on.
        if (task && !task.archivedAt && !task.data.accountId)
          await save(
            "tasks",
            {
              ...task.data,
              accountId,
              ownerId:
                task.data.ownerId && !memberIds.has(task.data.ownerId)
                  ? actor.userId
                  : task.data.ownerId,
            },
            task,
          );
        await save(
          "formsubmissions",
          {
            ...submission.data,
            files: filed,
            status: "filed",
            accountId,
            filedAt: now,
            filedBy: actor.userId,
          },
          submission,
        );
      } else if (
        (command.action === "formSubmission.dismiss" ||
          command.action === "formSubmission.reopen") &&
        original?.kind === "formsubmissions"
      ) {
        const submission = original as AmsRecord<"formsubmissions">;
        const dismissing = command.action === "formSubmission.dismiss";
        if (submission.data.status !== (dismissing ? "new" : "dismissed"))
          throw new AmsError(
            409,
            "submission_closed",
            dismissing
              ? "This submission was already filed or dismissed."
              : "Only a dismissed submission can be reopened.",
          );
        await save(
          "formsubmissions",
          {
            ...submission.data,
            status: dismissing ? "dismissed" : "new",
            dismissReason: dismissing ? reason() : "",
          },
          submission,
        );
        const task =
          dismissing && submission.data.taskId
            ? await tx.get("tasks", submission.data.taskId)
            : null;
        // Nothing is left to follow up on a dismissed submission.
        if (
          task &&
          !task.archivedAt &&
          task.data.status !== "done" &&
          !task.data.followUp.repeatEveryDays
        )
          await save(
            "tasks",
            {
              ...task.data,
              ownerId:
                task.data.ownerId && !memberIds.has(task.data.ownerId)
                  ? actor.userId
                  : task.data.ownerId,
              status: "done",
              completedAt: now,
              completedBy: actor.userId,
            },
            task,
          );
      } else
        throw new AmsError(
          400,
          "invalid_action",
          "This action does not apply to the selected record.",
        );

      if (!records.length)
        throw new AmsError(400, "no_changes", "No changes were made.");
      // The policy or opportunity leads; the items saved with it follow.
      if (["policies", "opportunities"].includes(command.kind))
        records.sort(
          (a, b) =>
            Number(a.kind === "exposures") - Number(b.kind === "exposures"),
        );
      const accountIds = new Set(
        records.map(accountOf).filter((id): id is string => Boolean(id)),
      );
      // A policy that moved also belongs in the history of the account it left.
      if (original?.kind === "policies") accountIds.add(accountOf(original)!);
      const roots = new Set<string>();
      for (const id of accountIds) {
        // Archived accounts may still be recorded by the archive/restore command.
        const account = await tx.get("accounts", id);
        roots.add(account?.data.consolidation?.targetId || id);
      }
      for (const id of roots) {
        accountIds.add(id);
        await tx.advanceAccountEpoch(id);
      }
      const sequence = await tx.nextSequence();
      if (verified.carrierSequence !== undefined && sequence !== verified.carrierSequence + 1)
        throw new AmsError(409, "stale_record", "Records changed during the carrier check. Recheck the file.");
      // A second file can have been checked before the first one was recorded.
      // Claim its evidence in this transaction, before the later file recheck.
      if (verified.carrierReservation) {
        const { keys, owner } = verified.carrierReservation;
        for (const key of keys) await tx.unique(key, owner);
      }
      const audit: AmsAudit = {
        id: command.id,
        sequence,
        commandId: command.id,
        action: command.action,
        actorId: actor.userId,
        actorName: actor.name,
        at: now,
        accountId: accountOf(records[0]),
        accountIds: [...accountIds],
        // Download evidence belongs only in the restricted review revision.
        reason: download || changes || assignment || response ? "" : command.reason,
        details: assignment || response ? {} : changes
          ? { action: changes.input.decision?.type ?? "scan" }
          : download
            ? { status: download.input.status, policyId: download.input.policyId }
            : command.data,
        records: records.map((record) => ({
          kind: record.kind,
          id: record.id,
          beforeVersion: previousVersions.get(record) ?? null,
          afterVersion: record.version,
          revision: record.revision,
        })),
      };
      tx.audit(audit);
      // Each record once, as this change leaves it.
      const left = new Map(records.map((one) => [`${one.kind}:${one.id}`, one]));
      // A staff receipt and any idempotent replay must never include the
      // manager-only case, even in the response to a successful command.
      const result = response
        ? { records: [], audit: { ...audit, records: [] } }
        : { records: [...left.values()], audit };
      tx.saveReceipt(command.id, {
        actorId: actor.userId,
        hash: fingerprint,
        result,
      });
      return result;
    };
    return together
      ? change(together.tx)
      : around.settle(
          () => this.deps.repository.transact(actor.tenantId, change),
          readDependents,
        );
  }
  private requireInitialState(kind: AmsKind, data: Record<string, unknown>) {
    if (kind === "accounts" && data.status === "archived")
      throw new AmsError(
        422,
        "lifecycle_required",
        "Create the account with its relationship, then use the archive action.",
      );
    if (
      kind === "opportunities" &&
      ["won", "lost"].includes(String(data.stage))
    )
      throw new AmsError(
        422,
        "lifecycle_required",
        "Create an open opportunity before recording the outcome.",
      );
    if (kind === "statements") {
      const parsed = parseAms(AMS_DATA_SCHEMAS.statements, data);
      if (
        parsed.rows.some(
          (row) =>
            row.status !== "unmatched" ||
            row.accepted ||
            row.withoutPolicy ||
            row.commissionId ||
            row.commissionVersion ||
            row.postedAt,
        )
      )
        throw new AmsError(
          422,
          "lifecycle_required",
          "Import statement rows before matching and posting them.",
        );
    }
    const initial: Partial<Record<AmsKind, Record<string, unknown>>> = {
      accounts: { consolidation: null, consolidatedAccountIds: [] },
      policies: {
        status: "draft",
        cancellationDate: null,
        returnPremiumCents: null,
        nonrenewal: null,
        reinstatements: [],
      },
      opportunities: {
        closedAt: null,
        policyId: null,
        outcomeReason: "",
        lossReason: null,
        followUpTaskId: null,
        followUp: null,
      },
      renewals: { stage: "review", replacementPolicyIds: [], findings: [] },
      tasks: {
        status: "open",
        completedAt: null,
        completedBy: null,
        workflow: null,
        followUp: AmsTaskFollowUpSchema.parse({}),
        reminderGeneration: 0,
        previousTaskId: null,
        nextTaskId: null,
      },
      services: { status: "open" },
      certificates: {
        status: "requested",
        preparation: null,
        issuedAt: null,
        issuedBy: null,
        documentId: null,
        policySnapshots: [],
        previousCertificateId: null,
        reissueReason: "",
        deliveries: [],
      },
      invoices: {
        status: "draft",
        paidCents: 0,
        carrierPaidCents: 0,
        taxPaidCents: 0,
        transferredCents: 0,
        producerPaidCents: 0,
        postingDate: null,
        postedAt: null,
      },
      commissions: {
        status: "expected",
        receivedCents: 0,
        differenceCents: 0,
        differenceReason: "",
        producerPaidCents: 0,
        hasReceipts: false,
        adjustsCommissionId: null,
      },
      statements: { status: "review" },
      suggestions: { status: "new", votes: [], response: "" },
      forms: { status: "draft", linkId: null, publishedAt: null },
    };
    for (const [field, expected] of Object.entries(initial[kind] ?? {}))
      if (field in data && digest(data[field]) !== digest(expected))
        throw new AmsError(
          422,
          "lifecycle_required",
          `Use the dedicated workflow to change ${field}.`,
        );
  }
  private validateGenericUpdate(
    record: AmsRecord,
    patch: Record<string, unknown>,
  ) {
    if (
      record.kind === "opportunities" &&
      ((record as AmsRecord<"opportunities">).data.closedAt ||
        ["won", "lost"].includes(String(patch.stage)))
    )
      throw new AmsError(
        409,
        "lifecycle_required",
        "Use the outcome controls. Closed opportunities retain their history.",
      );
    const current = record.data as Record<string, unknown>;
    for (const field of [
      "accountId",
      "importOrigin",
      "leadIds",
      "consolidation",
      "consolidatedAccountIds",
      "previousPolicyId",
      "completedAt",
      "completedBy",
      ...(record.kind === "opportunities"
        ? [
            "closedAt",
            "policyId",
            "outcomeReason",
            "lossReason",
            "followUpTaskId",
            "followUp",
            "previousOpportunityId",
            "formSubmissionId",
          ]
        : []),
      ...(record.kind === "tasks"
        ? [
            "workflow",
            "followUp",
            "reminderGeneration",
            "previousTaskId",
            "nextTaskId",
          ]
        : []),
      ...(record.kind === "invoices"
        ? [
            "paidCents",
            "carrierPaidCents",
            "taxPaidCents",
            "transferredCents",
            "postingDate",
            "postedAt",
          ]
        : []),
      "receivedCents",
      "differenceCents",
      "differenceReason",
      "producerPaidCents",
      "adjustsCommissionId",
      "hasReceipts",
      ...(record.kind === "policies"
        ? ["nonrenewal", "reinstatements", "returnPremiumCents"]
        : []),
      "issuedAt",
      "issuedBy",
      "policySnapshots",
      ...(record.kind === "certificates"
        ? [
            "preparation",
            "documentId",
            "deliveries",
            "previousCertificateId",
            "reissueReason",
          ]
        : []),
      ...(record.kind === "renewalsheets" ? ["accountId", "expirationDate"] : []),
      ...(record.kind === "suggestions" ? ["status", "votes", "response"] : []),
      ...(record.kind === "forms" ? ["status", "linkId", "publishedAt"] : []),
      "replacementPolicyIds",
    ])
      if (
        field in patch &&
        digest(orNothing(patch[field])) !== digest(orNothing(current[field]))
      )
        throw new AmsError(
          422,
          "immutable_field",
          `${field} is managed by the related workflow.`,
        );
    if (record.kind === "policies" && current.status !== "draft")
      throw new AmsError(
        409,
        "policy_revision_required",
        "Use an endorsement, cancellation, reinstatement, or new term to preserve the issued policy history.",
      );
    if (record.kind === "services" && current.status === "completed")
      throw new AmsError(
        409,
        "service_completed",
        "This request is already completed. Create a follow-up request to preserve its resolution.",
      );
    if (record.kind === "accounts" && patch.status === "archived")
      throw new AmsError(
        422,
        "lifecycle_required",
        "Use the archive action to retain the account relationship and record who archived it.",
      );
    if (record.kind === "invoices" && current.status !== "draft")
      throw new AmsError(
        409,
        "invoice_posted",
        "Posted invoices are immutable; reverse transactions and void before correcting them.",
      );
    if (
      record.kind === "commissions" &&
      (current.receivedCents !== 0 || current.hasReceipts)
    )
      throw new AmsError(
        409,
        "commission_posted",
        "Preserve reconciled amounts; create a separate adjustment transaction.",
      );
    if (
      record.kind === "certificates" &&
      ["issued", "void"].includes(String(current.status))
    )
      throw new AmsError(
        409,
        "certificate_finalized",
        "Issued certificate records are immutable. Void and create a new request.",
      );
    if (
      record.kind === "renewals" &&
      !nonterminalRenewals.has(String(current.stage))
    )
      throw new AmsError(
        409,
        "renewal_closed",
        "Preserve the outcome; create a new renewal case for further work.",
      );
    if (
      record.kind === "renewals" &&
      "findings" in patch &&
      digest(patch.findings ?? null) !== digest(current.findings ?? null)
    )
      throw new AmsError(
        422,
        "server_owned_field",
        "OpenAMS notes what it finds about each policy by itself.",
      );
    if (
      record.kind === "renewals" &&
      patch.stage &&
      !nonterminalRenewals.has(String(patch.stage))
    )
      throw new AmsError(
        422,
        "lifecycle_required",
        "Close the renewal with its replacement terms or a reason for loss.",
      );
    if (
      record.kind === "policies" &&
      patch.status &&
      patch.status !== current.status
    )
      throw new AmsError(
        422,
        "lifecycle_required",
        "Record policy issuance through the policy action.",
      );
    if (
      record.kind === "tasks" &&
      patch.status &&
      (patch.status === "done" || current.status === "done")
    )
      throw new AmsError(
        422,
        "lifecycle_required",
        "Use task completion or reopening to retain who finished it and when.",
      );
    if (
      record.kind === "commissions" &&
      patch.status &&
      !["expected", "exception"].includes(String(patch.status))
    )
      throw new AmsError(
        422,
        "lifecycle_required",
        "Use commission reconciliation to record actual receipts.",
      );
    if (record.kind === "services" && patch.status === "completed")
      throw new AmsError(
        422,
        "lifecycle_required",
        "Complete the request with a resolution.",
      );
    if (
      record.kind === "certificates" &&
      patch.status &&
      !["requested", "review"].includes(String(patch.status))
    )
      throw new AmsError(
        422,
        "lifecycle_required",
        "Use certificate issuance or void.",
      );
    if (
      record.kind === "invoices" &&
      patch.status &&
      patch.status !== current.status
    )
      throw new AmsError(
        422,
        "lifecycle_required",
        "Use invoice posting or void.",
      );
  }
}
