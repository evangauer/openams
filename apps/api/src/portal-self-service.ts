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
  type AmsKind,
  type AmsRecord,
  type PortalCertificateOffer,
  type PortalIdCardOffer,
} from "@openams/contracts";
import { AmsError, digest } from "./repository.js";
import { AmsService, parseAms } from "./service.js";
import { fileHash } from "./files.js";
import { processCertificatePdf } from "./certificate-renderer.js";
import { IdCardTooLong, renderIdCards } from "./portal-id-card.js";
import type { PortalAccess } from "./portal-persistence.js";
import type { PortalDependencies } from "./portal-routes.js";

/** Recorded beside shared documents: the agency's standing choice for one record. */
export const certificateShare = (id: string) => `selfcert_${id}`;
export const idCardShare = (id: string) => `idcard_${id}`;

const CLIENT_UNAVAILABLE =
  "Your agency is updating this certificate. Send a request and your team will issue it.";
/** The certificate's own date on common fillable forms. Policy dates are never touched. */
const DATE_FIELDS = new Set(["date", "date top", "certificate date"]);
const usDate = (date: string) =>
  `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}`;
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
  /** The one field that holds the holder's name and address, and nothing else. */
  holderKey: string;
};
/** Letters and digits only, so "Named Holder, Inc." and "named holder inc" compare equal. */
const words = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** Wording that gives whoever holds the certificate a status of their own. */
const HOLDER_STATUS =
  /certificate\s+holder|additional(ly)?\s+insured|waiver|subrogation|loss\s+payee|mortgagee|lender/i;
const STATUS_BOX = /addl|additional|insd|insured|subr|wvd|waiv|payee/i;
/**
 * Whether a copy for a new holder can be produced from this issued certificate, or the
 * reason (for staff) it cannot. A copy reuses every reviewed field, so anything that
 * could make those fields wrong, or that speaks about the holder, rules it out until
 * staff issue a fresh certificate.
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
  const current = policies.filter(
    (policy): policy is AmsRecord<"policies"> =>
      Boolean(policy) &&
      !policy!.archivedAt &&
      preparation.policyVersions.some(
        (reviewed) =>
          reviewed.id === policy!.id && reviewed.version === policy!.version,
      ) &&
      amsPolicyStatusAt(policy!.data, date) === "active",
  );
  if (current.length !== policies.length)
    return "A policy on it changed or is no longer active. Issue a fresh certificate to offer copies again.";
  // A copy keeps the original's owner, who must still be on the team.
  if (
    certificate.data.ownerId &&
    !members.some((m) => m.id === certificate.data.ownerId && m.active)
  )
    return "Its owner is no longer an active teammate. Issue a fresh certificate to offer copies again.";
  const { holderName, holderAddress } = certificate.data;
  const name = words(holderName);
  const street = words(holderAddress.line1);
  if (!name || !street)
    return "It needs a holder with a street address before copies can be offered.";
  const block = words(
    [
      holderName,
      holderAddress.line1,
      holderAddress.line2,
      holderAddress.city,
      holderAddress.state,
      holderAddress.postalCode,
    ].join(" "),
  );
  const text = Object.entries(preparation.fields).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  // Exactly one field, holding the holder's name and address and nothing more. A form
  // that splits the holder across fields, or repeats it, is not refilled.
  const holders = text.filter(([, value]) => words(value) === block);
  if (holders.length !== 1)
    return "The holder's name and address are not together in a single field of this form, so they cannot be replaced safely.";
  const holderKey = holders[0][0];
  const rest = text.filter(([key]) => key !== holderKey);
  if (
    rest.some(([, value]) => {
      const other = ` ${words(value)} `;
      return other.includes(` ${name} `) || other.includes(` ${street} `);
    })
  )
    return "Its wording names the original holder, so a copy for someone else would be wrong. Issue one without holder-specific wording to offer copies.";
  if (
    rest.some(([, value]) => HOLDER_STATUS.test(value)) ||
    Object.entries(preparation.fields).some(
      ([key, value]) => value === true && STATUS_BOX.test(key),
    )
  )
    return "It gives the certificate holder a status of their own (additional insured, waiver, loss payee), which a copy would extend to any holder. Those go through a request.";
  return { template, account, policies: current, holderKey };
}
async function certificateOffer(
  deps: PortalDependencies,
  tenant: string,
  certificate: AmsRecord<"certificates">,
  shared: Set<string>,
  date: string,
  forClient: boolean,
): Promise<PortalCertificateOffer> {
  const state = await certificateState(deps, tenant, certificate, date);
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
  const fields = Object.fromEntries(
    Object.entries(original.data.preparation!.fields).map(([key, value]) => [
      key,
      key === state.holderKey
        ? [
            input.holderName,
            input.line1,
            input.line2,
            `${input.city}, ${address.state} ${input.postalCode}`,
          ]
            .filter(Boolean)
            .join("\n")
        : typeof value === "string" && DATE_FIELDS.has(key.trim().toLowerCase())
          ? usDate(requestedDate)
          : value,
    ]),
  );
  // Rendered before anything is recorded: a holder the form cannot print leaves no trace.
  let pdf: Buffer | null = null;
  if (!(await done("document"))) {
    const source = await deps.files.get(state.template.data.storageKey);
    if (fileHash(source) !== state.template.data.sha256) throw unavailable();
    try {
      pdf = Buffer.from((await processCertificatePdf(source, fields)).bytes!);
    } catch (error) {
      if (error instanceof AmsError && error.status === 422)
        throw new AmsError(
          422,
          "holder_unprintable",
          "That name or address cannot be printed on this form. Use plain letters and numbers and a shorter name, or send a request.",
        );
      throw error;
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
        name: `Certificate - ${input.holderName
          .replace(/[\\/:*?"<>|]/g, " ")
          .slice(0, 80)
          .trim()}.pdf`,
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
  shared: Set<string>,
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
    unavailable:
      typeof state !== "string" ? "" : forClient ? CARD_UNAVAILABLE : state,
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

/** What this client can get on their own; only what the agency turned on is listed. */
export async function clientSelfService(
  deps: PortalDependencies,
  tenant: string,
  accountId: string,
  shared: Set<string>,
) {
  const { date } = await agencyProfile(deps, tenant);
  const [certificates, policies] = await Promise.all([
    all(deps, tenant, "certificates", accountId),
    all(deps, tenant, "policies", accountId),
  ]);
  return {
    certificates: await Promise.all(
      certificates
        .filter((row) => shared.has(certificateShare(row.id)))
        .map((row) => certificateOffer(deps, tenant, row, shared, date, true)),
    ),
    idCards: await Promise.all(
      policies
        .filter((row) => autoPolicy(row) && shared.has(idCardShare(row.id)))
        .map((row) => idCardOffer(deps, tenant, row, shared, date, true)),
    ),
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
        !(await deps.store.shared(access.tenantId, idCardShare(id)))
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
        await deps.store.list<{ id: string }>(
          tenant,
          "shares",
          deps.hosted ? { accountId } : {},
        )
      ).map((row) => row.id),
    );
  const account = async (tenant: string, id: string) => {
    const record = await deps.repository.get(tenant, "accounts", id);
    if (!record || record.archivedAt || record.data.consolidation)
      throw notFound();
    return record;
  };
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
            .map((row) =>
              certificateOffer(deps, tenant, row, shared, date, false),
            ),
        ),
        idCards: await Promise.all(
          policies
            .filter(autoPolicy)
            .map((row) => idCardOffer(deps, tenant, row, shared, date, false)),
        ),
      });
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
