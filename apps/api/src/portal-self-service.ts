/**
 * What a client can get without waiting on a request, each turned on by the agency:
 * a copy of a staff-issued certificate for a new holder, and auto ID cards. Both are
 * produced from the agency's reviewed records and filed like any other agency work.
 */
import {
  type Router,
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  AmsId,
  amsCalendarDate,
  amsPolicyStatusAt,
  PortalCertificateCopyInput,
  type AmsActor,
  type AmsCommandResult,
  type AmsData,
  type AmsKind,
  type AmsRecord,
  type PortalCertificateOffer,
  type PortalIdCardOffer,
} from "@openams/contracts";
import { AmsError, digest } from "./repository.js";
import { AmsService, parseAms } from "./service.js";
import { fileHash } from "./files.js";
import {
  copyFields,
  copyPlan,
  copyWording,
  type CopyPlan,
} from "./certificate-copies.js";
import { certificateFileName } from "./certificate-routes.js";
import { processCertificatePdf } from "./certificate-renderer.js";
import { IdCardTooLong, renderIdCards } from "./portal-id-card.js";
import type { PortalAccess } from "./portal-persistence.js";
import type { PortalDependencies } from "./portal-routes.js";
import {
  clientSeesPolicy,
  hiddenPolicies,
  hiddenShare,
  issuedCertificates,
  noticeShare,
  policyVisibility,
  shownShare,
  upcomingEnd,
} from "./portal-visibility.js";

/** Recorded beside shared documents: the agency's standing choice for one record. */
export const certificateShare = (id: string) => `selfcert_${id}`;
export const idCardShare = (id: string) => `idcard_${id}`;

const CLIENT_UNAVAILABLE =
  "Your agency is updating this certificate. Send a request and your team will issue it.";
const uuidFrom = (value: string) => {
  const hex = createHash("sha256").update(value).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const notFound = () =>
  new AmsError(404, "not_found", "This item is not available.");

async function all<K extends AmsKind>(
  deps: PortalDependencies,
  tenant: string,
  kind: K,
  accountId: string,
): Promise<AmsRecord<K>[]> {
  const rows: AmsRecord<K>[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.repository.list(tenant, kind, {
      limit: 200,
      includeArchived: "false",
      accountId,
      ...(cursor ? { cursor } : {}),
    });
    rows.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && rows.length < 1000);
  return rows;
}
async function agencyProfile(deps: PortalDependencies, tenant: string) {
  const [setup, brand] = await Promise.all([
    deps.repository.get(tenant, "workspace", "agency"),
    deps.hosted ? deps.hosted.sites.get(tenant) : null,
  ]);
  return {
    name: (
      brand?.name ||
      setup?.data.name ||
      (await deps.workspaceName(tenant))
    ).replace(/\s*·\s*Demo$/, ""),
    phone: brand?.supportPhone || setup?.data.phone || "",
    date: amsCalendarDate(
      new Date(),
      setup?.data.timeZone ||
        (await deps.timeZone?.(tenant).catch(() => null)) ||
        "UTC",
    ),
  };
}

/* ------------------------------------------------------------ certificates */

type CertificateReady = {
  template: AmsRecord<"certificatetemplates">;
  account: AmsRecord<"accounts">;
  policies: AmsRecord<"policies">[];
  plan: CopyPlan;
};
/**
 * Whether a copy for a new holder can be produced from this issued certificate, or the
 * reason (for staff) it cannot. The records it was reviewed against must still say the
 * same, and still be in force.
 */
async function certificateState(
  deps: PortalDependencies,
  tenant: string,
  certificate: AmsRecord<"certificates">,
  date: string,
): Promise<CertificateReady | string> {
  const { preparation } = certificate.data;
  if (certificate.data.status !== "issued")
    return "Only an issued certificate can be offered.";
  if (!preparation?.templateId)
    return "It was prepared outside OpenAMS, so there is no form to fill in again. Prepare one from an authorized template to offer copies.";
  const [template, account, policies, members] = await Promise.all([
    deps.repository.get(tenant, "certificatetemplates", preparation.templateId),
    deps.repository.get(tenant, "accounts", certificate.data.accountId),
    Promise.all(
      certificate.data.policyIds.map((id) =>
        deps.repository.get(tenant, "policies", id),
      ),
    ),
    deps.members(tenant),
  ]);
  const found = policies.filter((policy) => policy !== null);
  if ((await hiddenPolicies(deps, tenant, found)).size)
    return "A policy on it is hidden from the client. Show that policy to offer copies.";
  if (
    !template ||
    template.archivedAt ||
    template.data.revokedAt ||
    template.data.sha256 !== preparation.templateSha256
  )
    return "Its form edition is no longer approved. Issue a fresh certificate to offer copies again.";
  if (
    !account ||
    account.archivedAt ||
    account.version !== preparation.accountVersion
  )
    return "The account changed after this certificate was reviewed. Issue a fresh certificate to offer copies again.";
  const current = found.filter(
    (policy) =>
      !policy.archivedAt &&
      preparation.policyVersions.some(
        (reviewed) =>
          reviewed.id === policy.id && reviewed.version === policy.version,
      ) &&
      amsPolicyStatusAt(policy.data, date) === "active",
  );
  if (current.length !== policies.length)
    return "A policy on it changed or is no longer active. Issue a fresh certificate to offer copies again.";
  // It prints the policy's full term, which a new holder would take at its word.
  if (current.some(({ data }) => upcomingEnd(data, date)?.kind === "cancellation"))
    return "A policy on it has a cancellation coming, so clients can’t issue copies. Send new certificates yourself.";
  // A copy keeps the original's owner, who must still be on the team.
  if (
    certificate.data.ownerId &&
    !members.some((m) => m.id === certificate.data.ownerId && m.active)
  )
    return "Its owner is no longer an active teammate. Issue a fresh certificate to offer copies again.";
  const { name, legalName, dba } = account.data;
  const plan = copyPlan(
    template.data,
    certificate.data,
    preparation.fields,
    [name, legalName, dba],
  );
  return typeof plan === "string"
    ? plan
    : { template, account, policies: current, plan };
}
async function certificateOffer(
  deps: PortalDependencies,
  tenant: string,
  certificate: AmsRecord<"certificates">,
  state: CertificateReady | string,
  shared: Set<string>,
  forClient: boolean,
): Promise<PortalCertificateOffer> {
  const policies =
    typeof state === "string"
      ? await Promise.all(
          certificate.data.policyIds.map((id) =>
            deps.repository.get(tenant, "policies", id),
          ),
        )
      : state.policies;
  return {
    id: certificate.id,
    accountId: certificate.data.accountId,
    coverage: policies
      .flatMap((policy) => (policy ? [policy.data.line] : []))
      .join(", "),
    holderName: certificate.data.holderName,
    issuedAt: certificate.data.issuedAt ?? certificate.createdAt,
    enabled: shared.has(certificateShare(certificate.id)),
    unavailable:
      typeof state !== "string" ? "" : forClient ? CLIENT_UNAVAILABLE : state,
  };
}

/**
 * The certificates a client may copy, last reviewed first. Those that would print the same
 * copy are one choice, so approving each one an agency issues doesn't repeat it.
 */
async function clientOffers(
  deps: PortalDependencies,
  tenant: string,
  certificates: AmsRecord<"certificates">[],
  shared: Set<string>,
  date: string,
) {
  const issued = ({ data, createdAt }: AmsRecord<"certificates">) =>
    data.issuedAt ?? createdAt;
  const rows = await Promise.all(
    [...certificates]
      .sort((a, b) => issued(b).localeCompare(issued(a)))
      .map(async (row) => ({
        row,
        state: await certificateState(deps, tenant, row, date),
      })),
  );
  const latest = new Map<string, string>();
  /** Each certificate's choice: itself, or a later one that says the same. */
  const choices = new Map<string, string>();
  for (const { row, state } of rows) {
    if (typeof state === "string") continue;
    const says = JSON.stringify([
      state.template.id,
      [...row.data.policyIds].sort(),
      copyWording(
        state.template.data,
        state.plan,
        row.data.preparation!.fields,
      ),
    ]);
    if (!latest.has(says)) latest.set(says, row.id);
    choices.set(row.id, latest.get(says)!);
  }
  return {
    choices,
    offers: await Promise.all(
      rows
        .filter(({ row }) => (choices.get(row.id) ?? row.id) === row.id)
        .map(({ row, state }) =>
          certificateOffer(deps, tenant, row, state, shared, true),
        ),
    ),
  };
}

/** Issues a copy of a reviewed certificate to the holder a client entered. */
async function issueCertificateCopy(
  deps: PortalDependencies,
  access: PortalAccess,
  certificateId: string,
  input: z.infer<typeof PortalCertificateCopyInput>,
) {
  const tenant = access.tenantId;
  const original = await deps.repository.get(
    tenant,
    "certificates",
    certificateId,
  );
  if (
    !original ||
    original.archivedAt ||
    original.data.accountId !== access.accountId ||
    !(await deps.store.shared(tenant, certificateShare(certificateId)))
  )
    throw notFound();
  const actor: AmsActor = {
    tenantId: tenant,
    userId: `portal_${access.id}`,
    name: access.name,
    role: "member",
  };
  const mismatch = () =>
    new AmsError(
      409,
      "retry_mismatch",
      "This request ID was already used. Start again.",
    );
  const unavailable = () =>
    new AmsError(409, "certificate_unavailable", CLIENT_UNAVAILABLE);
  // Every step has its own ID derived from the client's, so a retry resumes the work.
  const stepId = (name: string) => uuidFrom(`${input.id}:${name}`);
  const done = async (name: string) => {
    const prior = await deps.repository.transact(tenant, (tx) =>
      tx.receipt(stepId(name)),
    );
    if (prior && prior.actorId !== actor.userId) throw mismatch();
    return prior?.result ?? null;
  };
  const once = async (
    name: string,
    run: (id: string) => Promise<AmsCommandResult>,
  ) => {
    const prior = await done(name);
    if (prior) return prior;
    try {
      return await run(stepId(name));
    } catch (error) {
      // The agency's records no longer allow this copy; the client is told to ask.
      if (error instanceof AmsError && [409, 422].includes(error.status))
        throw unavailable();
      throw error;
    }
  };
  const address = {
    line1: input.line1,
    line2: input.line2,
    city: input.city,
    state: input.state.toUpperCase(),
    postalCode: input.postalCode,
    country: "US",
  };
  const sameHolder = (copy: AmsRecord<"certificates">) =>
    copy.data.holderName === input.holderName &&
    (["line1", "line2", "city", "state", "postalCode"] as const).every(
      (key) => copy.data.holderAddress[key] === address[key],
    );
  const copyOf = async (result: AmsCommandResult) => {
    const id = result.records.find(
      (record) => record.kind === "certificates" && record.id !== original.id,
    )?.id;
    const copy = id
      ? await deps.repository.get(tenant, "certificates", id)
      : null;
    if (!copy || copy.data.previousCertificateId !== original.id)
      throw mismatch();
    return copy;
  };

  // A finished request answers with what it produced, if the client may still open it.
  const started = await done("reissue");
  if (started && (await done("deliver"))) {
    const copy = await copyOf(started);
    if (!sameHolder(copy)) throw mismatch();
    const document = copy.data.documentId
      ? await deps.repository.get(tenant, "documents", copy.data.documentId)
      : null;
    if (
      copy.data.status !== "issued" ||
      !document ||
      document.archivedAt ||
      !(await deps.store.shared(tenant, document.id))
    )
      throw unavailable();
    return { documentId: document.id, name: document.data.name };
  }

  const agency = await agencyProfile(deps, tenant);
  const state = await certificateState(deps, tenant, original, agency.date);
  if (typeof state === "string") throw unavailable();
  if (address.line2 && !state.plan.suite)
    throw new AmsError(
      422,
      "holder_unprintable",
      "This form has no separate place for a suite or unit. Add it to the street address, or send a request.",
    );
  const service = new AmsService({
    repository: deps.repository,
    members: deps.members,
    ...(deps.timeZone ? { timeZone: deps.timeZone } : {}),
  });
  const reason = `Copy for a new holder issued by ${access.name} in the client portal, under the agency's approval of certificate ${original.id}. Only the holder and date differ from the reviewed original.`;
  // The copy keeps the date of its first attempt, so a retry prints the same thing.
  const requestedDate = started
    ? (await copyOf(started)).data.requestedDate
    : agency.date;
  const fields = copyFields(
    state.template.data,
    state.plan,
    original.data.preparation!.fields,
    { holderName: input.holderName, holderAddress: address, holderEmail: "" },
    requestedDate,
  );
  // Rendered before anything is recorded: a holder the form cannot print leaves no trace.
  let pdf: Buffer | null = null;
  if (!(await done("document"))) {
    const source = await deps.files.get(state.template.data.storageKey);
    if (fileHash(source) !== state.template.data.sha256) throw unavailable();
    try {
      pdf = Buffer.from((await processCertificatePdf(source, fields)).bytes!);
    } catch (error) {
      if (!(error instanceof AmsError)) throw error;
      throw error.code === "invalid_template"
        ? new AmsError(
            422,
            "holder_unprintable",
            "That name or address cannot be printed on this form. Use plain letters and numbers and a shorter name, or send a request.",
          )
        : new AmsError(
            503,
            "certificate_not_made",
            "Your certificate could not be made just now. Try again in a minute, or send a request.",
          );
    }
  }

  let copy = await copyOf(
    await once("reissue", (id) =>
      service.execute(actor, {
        id,
        kind: "certificates",
        action: "certificate.reissue",
        recordId: original.id,
        expectedVersion: original.version,
        data: { policyIds: original.data.policyIds, requestedDate },
        reason,
      }),
    ),
  );
  const reread = async () =>
    (await deps.repository.get(tenant, "certificates", copy.id))!;
  await once("holder", (id) =>
    service.execute(actor, {
      id,
      kind: "certificates",
      action: "update",
      recordId: copy.id,
      expectedVersion: copy.version,
      data: {
        holderId: null,
        holderName: input.holderName,
        holderAddress: address,
        holderEmail: "",
      },
      reason,
    }),
  );
  copy = await reread();
  if (!sameHolder(copy)) throw mismatch();
  const filed = await once("document", async (id) => {
    const bytes = pdf!;
    const sha256 = fileHash(bytes);
    const storageKey = `ams-documents/${tenant}/${id}/${sha256}`;
    await deps.files.put(storageKey, bytes, "application/pdf");
    return service.createDocument(actor, {
      id,
      action: "create",
      kind: "documents",
      reason,
      data: {
        accountId: state.account.id,
        name: certificateFileName(input.holderName),
        mediaType: "application/pdf",
        bytes: bytes.length,
        sha256,
        storageKey,
        category: "certificate",
        description: `Copy of certificate ${original.id} for ${input.holderName}, issued in the client portal from ${state.template.data.name} (${state.template.data.edition}).`,
      },
    });
  });
  const document = filed.records.find(
    (record): record is AmsRecord<"documents"> => record.kind === "documents",
  )!;
  await once("prepare", (id) =>
    service.prepareCertificate(actor, {
      id,
      kind: "certificates",
      action: "certificate.prepare",
      recordId: copy.id,
      expectedVersion: copy.version,
      reason,
      data: {
        documentId: document.id,
        preparation: {
          formId: state.template.data.name,
          templateId: state.template.id,
          templateSha256: state.template.data.sha256,
          accountVersion: state.account.version,
          policyVersions: state.policies.map((policy) => ({
            id: policy.id,
            version: policy.version,
          })),
          fields,
          requestFingerprint: digest({
            operation: "portal-certificate-copy",
            certificateId: original.id,
            input,
          }),
        },
      },
    }),
  );
  copy = await reread();
  await once("issue", (id) =>
    service.execute(actor, {
      id,
      kind: "certificates",
      action: "certificate.issue",
      recordId: copy.id,
      expectedVersion: copy.version,
      reason,
      data: { documentId: document.id, reviewed: true },
    }),
  );
  copy = await reread();
  if (copy.data.status !== "issued") throw unavailable();
  // The client can open it before the record says it reached them.
  await deps.store.share(
    tenant,
    access.id,
    document.id,
    true,
    access.accountId,
  );
  await once("deliver", (id) =>
    service.execute(actor, {
      id,
      kind: "certificates",
      action: "certificate.deliver",
      recordId: copy.id,
      expectedVersion: copy.version,
      reason,
      data: {
        recipient: access.name,
        method: "portal",
        deliveredAt: new Date().toISOString(),
        evidence: `Issued and made available to ${access.name} (${access.email}) in the client portal.`,
        confirmed: true,
      },
    }),
  );
  return { documentId: document.id, name: document.data.name };
}

/* ---------------------------------------------------------------- ID cards */

type Vehicle = { description: string; vin: string };
/** The vehicles a card can be drawn for, or the reason (for staff) there are none. */
async function idCardState(
  deps: PortalDependencies,
  tenant: string,
  policy: AmsRecord<"policies">,
  date: string,
): Promise<Vehicle[] | string> {
  if (amsPolicyStatusAt(policy.data, date) !== "active")
    return "This policy is not active.";
  const exposures = await Promise.all(
    policy.data.exposureIds.map((id) =>
      deps.repository.get(tenant, "exposures", id),
    ),
  );
  const vehicles = exposures.flatMap((exposure) => {
    if (!exposure || exposure.archivedAt || exposure.data.kind !== "vehicle")
      return [];
    const value = (key: string) => String(exposure.data.values[key] ?? "");
    const description = [value("year"), value("make"), value("model")]
      .filter(Boolean)
      .join(" ");
    return value("vin") && description
      ? [{ description, vin: value("vin") }]
      : [];
  });
  return vehicles.length
    ? vehicles.slice(0, 60)
    : "List this policy's vehicles with their year, make, model and VIN to offer ID cards.";
}
const autoPolicy = (policy: AmsRecord<"policies">) =>
  /auto/i.test(policy.data.line) && policy.data.status !== "draft";
async function idCardOffer(
  deps: PortalDependencies,
  tenant: string,
  policy: AmsRecord<"policies">,
  { shared, hidden }: Choices,
  date: string,
  forClient: boolean,
): Promise<PortalIdCardOffer> {
  const state = await idCardState(deps, tenant, policy, date);
  return {
    policyId: policy.id,
    accountId: policy.data.accountId,
    line: policy.data.line,
    number: policy.data.number,
    carrier: policy.data.carrier,
    vehicles: typeof state === "string" ? 0 : state.length,
    enabled: shared.has(idCardShare(policy.id)),
    unavailable: hidden.has(policy.id)
      ? "This policy is hidden from the client."
      : typeof state !== "string"
        ? ""
        : forClient
          ? CARD_UNAVAILABLE
          : state,
  };
}
const CARD_UNAVAILABLE = "Ask your team for a current ID card.";
async function idCardPdf(
  deps: PortalDependencies,
  tenant: string,
  policy: AmsRecord<"policies">,
  forClient = false,
) {
  const agency = await agencyProfile(deps, tenant);
  const [vehicles, account] = await Promise.all([
    idCardState(deps, tenant, policy, agency.date),
    deps.repository.get(tenant, "accounts", policy.data.accountId),
  ]);
  if (typeof vehicles === "string" || !account || account.archivedAt)
    throw new AmsError(
      409,
      "id_card_unavailable",
      forClient
        ? CARD_UNAVAILABLE
        : typeof vehicles === "string"
          ? vehicles
          : "This item is not available.",
    );
  const { address } = account.data;
  return renderIdCards({
    agency,
    carrier: policy.data.carrier,
    naic: policy.data.carrierNaic,
    policyNumber: policy.data.number,
    effectiveDate: policy.data.effectiveDate,
    expirationDate: policy.data.expirationDate,
    insured: {
      name: account.data.legalName || account.data.name,
      address: [
        address.line1,
        address.line2,
        [address.city, address.state, address.postalCode]
          .filter(Boolean)
          .join(" "),
      ].filter(Boolean),
    },
    vehicles,
    producedDate: agency.date,
  }).catch((error: unknown) => {
    // Nothing that identifies the policy or a vehicle is shortened to make it fit.
    if (error instanceof IdCardTooLong)
      throw new AmsError(
        409,
        "id_card_unavailable",
        forClient
          ? CARD_UNAVAILABLE
          : "A name or number on this policy is too long to print on a card in full. Share the carrier's ID cards as a document instead.",
      );
    throw error;
  });
}
const sendPdf = (res: Response, name: string, bytes: Buffer) =>
  res
    .set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/'/g, "%27")}`,
      "X-Content-Type-Options": "nosniff",
    })
    .send(bytes);
const idCardName = (policy: AmsRecord<"policies">) =>
  `ID cards ${policy.data.number.replace(/[^A-Za-z0-9 _-]/g, " ").trim()}.pdf`;

/* -------------------------------------------------------- snapshot & routes */

/** What the agency chose for an account: what is shared or on, and the policies it hid. */
interface Choices {
  shared: Set<string>;
  hidden: Set<string>;
}
/**
 * What this client was given and can get on their own; only what the agency shared or
 * turned on is listed.
 */
export async function clientSelfService(
  deps: PortalDependencies,
  tenant: string,
  accountId: string,
  { policies, documents, ...choices }: Choices & {
    policies: AmsRecord<"policies">[];
    documents: AmsRecord<"documents">[];
  },
) {
  const { shared, hidden } = choices;
  const [{ date }, certificates] = await Promise.all([
    agencyProfile(deps, tenant),
    all(deps, tenant, "certificates", accountId),
  ]);
  // A certificate can list a policy still filed under an account merged into this one.
  const own = new Set(policies.map(({ id }) => id));
  const others = (
    await Promise.all(
      [...new Set(certificates.flatMap(({ data }) => data.policyIds))]
        .filter((id) => !own.has(id))
        .map((id) => deps.repository.get(tenant, "policies", id)),
    )
  ).filter((policy) => policy !== null);
  const { offers, choices: offered } = await clientOffers(
    deps,
    tenant,
    certificates.filter(
      (row) =>
        shared.has(certificateShare(row.id)) &&
        !row.data.policyIds.some((id) => hidden.has(id)),
    ),
    shared,
    date,
  );
  /** What to start from to make a certificate again: a client's own copy says what its original does. */
  const again = new Map(
    certificates.map(({ id, createdBy, data }) => [
      id,
      offered.get(
        (createdBy.startsWith("portal_") && data.previousCertificateId) || id,
      ),
    ]),
  );
  return {
    certificates: offers,
    idCards: await Promise.all(
      policies
        .filter(
          (row) =>
            autoPolicy(row) &&
            shared.has(idCardShare(row.id)) &&
            clientSeesPolicy(row, hidden),
        )
        .map((row) => idCardOffer(deps, tenant, row, choices, date, true)),
    ),
    issuedCertificates: issuedCertificates(
      {
        certificates,
        policies: [...policies, ...others].filter(
          (policy) => !policy.archivedAt,
        ),
        documents,
      },
      shared,
      date,
    ).map((row) => ({ ...row, offerId: again.get(row.id) })),
  };
}

const safe =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res).catch(next);
  };
export function mountClientSelfService(
  router: Router,
  deps: PortalDependencies,
) {
  router.post(
    "/portal/certificates/:id/copy",
    safe(async (req, res) => {
      const access = res.locals.portal as PortalAccess;
      res.json(
        await issueCertificateCopy(
          deps,
          access,
          parseAms(AmsId, req.params.id),
          parseAms(PortalCertificateCopyInput, req.body),
        ),
      );
    }),
  );
  router.get(
    "/portal/id-cards/:id",
    safe(async (req, res) => {
      const access = res.locals.portal as PortalAccess;
      const id = parseAms(AmsId, req.params.id);
      const policy = await deps.repository.get(access.tenantId, "policies", id);
      if (
        !policy ||
        policy.archivedAt ||
        policy.data.accountId !== access.accountId ||
        !autoPolicy(policy) ||
        !(await deps.store.shared(access.tenantId, idCardShare(id))) ||
        (await hiddenPolicies(deps, access.tenantId, [policy])).size
      )
        throw notFound();
      const bytes = await idCardPdf(deps, access.tenantId, policy, true);
      await deps.store.recordAccess(
        access.tenantId,
        access.id,
        "document_download",
        idCardShare(id),
      );
      sendPdf(res, idCardName(policy), bytes);
    }),
  );
}
export function mountTeamSelfService(
  router: Router,
  deps: PortalDependencies,
  handle: (
    fn: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
  ) => (req: Request, res: Response, next: NextFunction) => void,
) {
  const sharedFor = async (tenant: string, accountId: string) =>
    new Set(
      (
        await deps.store.list<{ id: string; accountId?: string }>(
          tenant,
          "shares",
          deps.hosted ? { accountId } : {},
        )
      )
        // A local store's oldest shares don't say whose they are.
        .filter((row) => !row.accountId || row.accountId === accountId)
        .map((row) => row.id),
    );
  const account = async (tenant: string, id: string) => {
    const record = await deps.repository.get(tenant, "accounts", id);
    if (!record || record.archivedAt || record.data.consolidation)
      throw notFound();
    return record;
  };
  /** What this account's clients can open, by record. Its files are shown by their own IDs. */
  router.get(
    "/ams/portal/accounts/:id/shared",
    handle(async (req, res, { tenantId }) => {
      const { id } = await account(tenantId, parseAms(AmsId, req.params.id));
      res.json({ shared: [...(await sharedFor(tenantId, id))] });
    }),
  );
  router.get(
    "/ams/portal/accounts/:id/self-service",
    handle(async (req, res, actor) => {
      const tenant = actor.tenantId;
      const accountId = (await account(tenant, parseAms(AmsId, req.params.id)))
        .id;
      const [shared, { date }, certificates, policies] = await Promise.all([
        sharedFor(tenant, accountId),
        agencyProfile(deps, tenant),
        all(deps, tenant, "certificates", accountId),
        all(deps, tenant, "policies", accountId),
      ]);
      const hidden = await hiddenPolicies(deps, tenant, policies, shared);
      res.json({
        certificates: await Promise.all(
          certificates
            // Certificates staff issued; a client's own copies are not offered onward.
            .filter(
              (row) =>
                row.data.status === "issued" &&
                !row.createdBy.startsWith("portal_"),
            )
            .sort((a, b) =>
              (b.data.issuedAt ?? "").localeCompare(a.data.issuedAt ?? ""),
            )
            .slice(0, 50)
            .map(async (row) =>
              certificateOffer(
                deps,
                tenant,
                row,
                await certificateState(deps, tenant, row, date),
                shared,
                false,
              ),
            ),
        ),
        idCards: await Promise.all(
          policies
            .filter(autoPolicy)
            .map((row) =>
              idCardOffer(deps, tenant, row, { shared, hidden }, date, false),
            ),
        ),
        policies: policyVisibility(policies, { shared, hidden }, date),
      });
    }),
  );
  router.post(
    "/ams/portal/policies/:id/visibility",
    handle(async (req, res, actor) => {
      const id = parseAms(AmsId, req.params.id);
      const { part, shown } = parseAms(
        z
          .object({ part: z.enum(["policy", "notice"]), shown: z.boolean() })
          .strict(),
        req.body,
      );
      const policy = await deps.repository.get(actor.tenantId, "policies", id);
      if (!policy || policy.archivedAt || policy.data.status === "draft")
        throw notFound();
      await account(actor.tenantId, policy.data.accountId);
      const share = (key: string, on: boolean) =>
        deps.store.share(
          actor.tenantId,
          actor.userId,
          key,
          on,
          policy.data.accountId,
        );
      if (part === "policy") {
        // Only this term changes. One that already renewed it keeps what it had from it.
        const { accountId } = policy.data;
        const [policies, shared] = await Promise.all([
          all(deps, actor.tenantId, "policies", accountId),
          sharedFor(actor.tenantId, accountId),
        ]);
        const hidden = await hiddenPolicies(
          deps,
          actor.tenantId,
          policies,
          shared,
        );
        for (const term of policies) {
          const choices = [hiddenShare(term.id), shownShare(term.id)];
          if (
            term.data.previousPolicyId === id &&
            term.data.status !== "draft" &&
            !choices.some((choice) => shared.has(choice))
          )
            await share(choices[hidden.has(term.id) ? 0 : 1], true);
        }
        await share(shown ? shownShare(id) : hiddenShare(id), true);
        await share(shown ? hiddenShare(id) : shownShare(id), false);
      } else {
        const { date } = await agencyProfile(deps, actor.tenantId);
        const end = upcomingEnd(policy.data, date);
        if (!end)
          throw new AmsError(
            409,
            "no_notice",
            "This policy has no coming cancellation or non-renewal on its record.",
          );
        await share(noticeShare(id, end), shown);
      }
      res.json({ ok: true });
    }),
  );
  const enabled = (req: Request) =>
    parseAms(z.object({ enabled: z.boolean() }).strict(), req.body).enabled;
  router.post(
    "/ams/portal/certificates/:id/self-service",
    handle(async (req, res, actor) => {
      // Letting a client issue copies is a standing authorization, like a template.
      if (!["admin", "manager"].includes(actor.role))
        throw new AmsError(
          403,
          "permission_denied",
          "An administrator or manager decides which certificates clients can issue.",
        );
      const id = parseAms(AmsId, req.params.id);
      const on = enabled(req);
      const certificate = await deps.repository.get(
        actor.tenantId,
        "certificates",
        id,
      );
      if (!certificate || certificate.archivedAt) throw notFound();
      await account(actor.tenantId, certificate.data.accountId);
      if (on) {
        const { date } = await agencyProfile(deps, actor.tenantId);
        const state = await certificateState(
          deps,
          actor.tenantId,
          certificate,
          date,
        );
        if (typeof state === "string")
          throw new AmsError(409, "certificate_unavailable", state);
      }
      await deps.store.share(
        actor.tenantId,
        actor.userId,
        certificateShare(id),
        on,
        certificate.data.accountId,
      );
      res.json({ ok: true });
    }),
  );
  const policyFor = async (actor: AmsActor, id: string) => {
    const policy = await deps.repository.get(actor.tenantId, "policies", id);
    if (!policy || policy.archivedAt || !autoPolicy(policy)) throw notFound();
    await account(actor.tenantId, policy.data.accountId);
    return policy;
  };
  router.post(
    "/ams/portal/id-cards/:id",
    handle(async (req, res, actor) => {
      const policy = await policyFor(actor, parseAms(AmsId, req.params.id));
      const on = enabled(req);
      if (on) {
        const { date } = await agencyProfile(deps, actor.tenantId);
        const state = await idCardState(deps, actor.tenantId, policy, date);
        if (typeof state === "string")
          throw new AmsError(409, "id_card_unavailable", state);
        // Offered only if the cards can be drawn in full today.
        await idCardPdf(deps, actor.tenantId, policy);
      }
      await deps.store.share(
        actor.tenantId,
        actor.userId,
        idCardShare(policy.id),
        on,
        policy.data.accountId,
      );
      res.json({ ok: true });
    }),
  );
  router.get(
    "/ams/portal/id-cards/:id/preview",
    handle(async (req, res, actor) => {
      const policy = await policyFor(actor, parseAms(AmsId, req.params.id));
      sendPdf(
        res,
        idCardName(policy),
        await idCardPdf(deps, actor.tenantId, policy),
      );
    }),
  );
}
