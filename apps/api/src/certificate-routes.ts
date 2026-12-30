import express, {
  type Router,
  type Request,
  type Response,
  type RequestHandler,
} from "express";
import { z } from "zod";
import {
  AmsCertificatePreparationSchema,
  AmsCertificateSchema,
  AmsCertificateValuesSchema,
  AmsId,
  amsCalendarDate,
  amsCanWrite,
  amsPolicyStatusAt,
  type AmsActor,
  type AmsData,
  type AmsRecord,
  type AmsCommandResult,
} from "@openams/contracts";
import { AmsError, digest } from "./repository.js";
import { fileHash, requestFile } from "./files.js";
import { parseAms, type AmsService } from "./service.js";
import type { AmsRouterDependencies } from "./routes.js";
import { holderMatches, type Holder } from "./certificate-copies.js";
import { standardCertificate } from "./certificate-form.js";
import { processCertificatePdf } from "./certificate-renderer.js";

type Handle = (
  action: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
) => RequestHandler;
type Sources = {
  form: { record: AmsRecord<"certificatetemplates">; bytes: Buffer };
  account: AmsRecord<"accounts">;
  policies: AmsRecord<"policies">[];
};

const version = z.string().min(1).max(250);
const seen = z.object({ id: AmsId, version }).strict();
/** The form, what it says, and the versions of the records a person read it against. */
const filling = z
  .object({
    commandId: z.string().uuid(),
    templateId: AmsId,
    accountVersion: version,
    policyVersions: z.array(seen).min(1).max(25),
    fields: AmsCertificateValuesSchema,
    typed: AmsCertificatePreparationSchema.shape.typed,
  })
  .strict();
type Filling = z.infer<typeof filling>;

/** What a certificate's PDF is called wherever it is filed or downloaded. */
export const certificateFileName = (holder: string) =>
  `Certificate - ${
    holder
      .replace(/[\\/:*?"<>|\s]+/g, " ")
      .slice(0, 80)
      .trim() || "holder"
  }.pdf`;
/** An ID for one step of a larger change, so that a retry finds it again. */
const stepId = (commandId: string, step: string) => {
  const hex = digest({ operation: `certificate-${step}`, commandId });
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const sendPdf = (res: Response, bytes: Buffer, disposition: string) =>
  res
    .set({
      "Content-Type": "application/pdf",
      "Content-Disposition": disposition,
      "X-Content-Type-Options": "nosniff",
    })
    .send(bytes);

export function mountCertificateRoutes(
  router: Router,
  deps: AmsRouterDependencies,
  handle: Handle,
  service: () => AmsService,
) {
  async function replay(actor: AmsActor, id: string, fingerprint: string) {
    const receipt = await deps
      .repository()
      .transact(actor.tenantId, (tx) => tx.receipt(id));
    if (!receipt) return null;
    const data = receipt.result.audit.details as Record<string, unknown>;
    const prior =
      data.requestFingerprint ??
      (data.preparation as Record<string, unknown> | undefined)
        ?.requestFingerprint;
    if (receipt.actorId !== actor.userId || prior !== fingerprint)
      throw new AmsError(
        409,
        "idempotency_conflict",
        "This operation ID was already used for a different request.",
      );
    return { ...receipt.result, replayed: true };
  }
  const mustManage = (actor: AmsActor) => {
    if (!amsCanWrite(actor.role, "certificatetemplates"))
      throw new AmsError(
        403,
        "permission_denied",
        "An administrator or manager must authorize templates.",
      );
  };
  const mustPrepare = (actor: AmsActor) => {
    if (!amsCanWrite(actor.role, "certificates"))
      throw new AmsError(
        403,
        "permission_denied",
        "Your role cannot prepare certificates.",
      );
  };
  async function template(actor: AmsActor, id: string) {
    const record = await deps
      .repository()
      .get(actor.tenantId, "certificatetemplates", id);
    if (!record || record.archivedAt)
      throw new AmsError(
        404,
        "not_found",
        "Template not found in your agency.",
      );
    if (record.data.revokedAt)
      throw new AmsError(
        409,
        "template_revoked",
        "This form edition has been revoked.",
      );
    if (
      !record.data.storageKey.startsWith(
        `ams-documents/${actor.tenantId}/templates/`,
      )
    )
      throw new AmsError(
        409,
        "template_integrity",
        "Invalid template reference.",
      );
    const bytes = await deps.files.get(record.data.storageKey);
    if (
      bytes.length !== record.data.bytes ||
      fileHash(bytes) !== record.data.sha256
    )
      throw new AmsError(
        409,
        "template_integrity",
        "The template bytes no longer match the approved edition.",
      );
    return { record, bytes };
  }
  /** Files a form edition under the approval of the person adding it. */
  async function authorize(
    actor: AmsActor,
    commandId: string,
    requestFingerprint: string,
    form: Pick<
      AmsData<"certificatetemplates">,
      "name" | "edition" | "authorization" | "fields" | "mapping"
    > & { bytes: Buffer },
    reason: string,
  ) {
    const { bytes, ...details } = form;
    const sha256 = fileHash(bytes);
    const storageKey = `ams-documents/${actor.tenantId}/templates/${commandId}/${sha256}`;
    await deps.files.put(storageKey, bytes, "application/pdf");
    return service().registerPdfTemplate(actor, {
      id: commandId,
      action: "create",
      kind: "certificatetemplates",
      reason,
      data: {
        ...details,
        authorizedBy: actor.userId,
        authorizedAt: new Date().toISOString(),
        storageKey,
        sha256,
        bytes: bytes.length,
        requestFingerprint,
      },
    });
  }
  router.post(
    "/ams/certificate-templates",
    express.raw({ type: "application/octet-stream", limit: "5mb" }),
    handle(async (req, res, actor) => {
      mustManage(actor);
      const input = parseAms(
        z
          .object({
            commandId: z.string().uuid(),
            name: z.string().trim().min(1).max(200),
            edition: z.string().trim().min(1).max(200),
            authorization: z.string().trim().min(1).max(200),
            authorized: z.literal("true"),
          })
          .strict(),
        req.query,
      );
      const pdf = requestFile(
        req,
        "Upload a fillable PDF as application/octet-stream.",
      );
      const requestFingerprint = digest({
        operation: "template",
        ...input,
        sha256: fileHash(pdf),
      });
      const prior = await replay(actor, input.commandId, requestFingerprint);
      if (prior) {
        res.json(prior);
        return;
      }
      const checked = await processCertificatePdf(pdf, undefined, "upload");
      const { name, edition, authorization } = input;
      const result = await authorize(
        actor,
        input.commandId,
        requestFingerprint,
        {
          name,
          edition,
          authorization,
          fields: checked.fields,
          bytes: checked.bytes ? Buffer.from(checked.bytes) : pdf,
        },
        checked.bytes
          ? "Agency authorization of certificate form edition. Kept without its buttons, scripts, links and signature boxes"
          : "Agency authorization of certificate form edition",
      );
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );
  router.post(
    "/ams/certificate-templates/standard",
    handle(async (req, res, actor) => {
      mustManage(actor);
      const { commandId } = parseAms(
        z.object({ commandId: z.string().uuid() }).strict(),
        req.body,
      );
      const requestFingerprint = digest({ operation: "standard-template" });
      const prior = await replay(actor, commandId, requestFingerprint);
      if (prior) {
        res.json(prior);
        return;
      }
      const form = await standardCertificate();
      const { items } = await deps
        .repository()
        .list(actor.tenantId, "certificatetemplates", {
          limit: 200,
          includeArchived: "false",
        });
      if (
        items.some(
          ({ data }) => !data.revokedAt && data.sha256 === fileHash(form.bytes),
        )
      )
        throw new AmsError(
          409,
          "template_exists",
          "Your agency already has this form.",
        );
      const result = await authorize(
        actor,
        commandId,
        requestFingerprint,
        form,
        "Agency authorization of the certificate form OpenAMS draws",
      );
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );
  router.get(
    "/ams/certificate-templates/:id/content",
    handle(async (req, res, actor) => {
      const { bytes } = await template(actor, parseAms(AmsId, req.params.id));
      sendPdf(res, bytes, 'attachment; filename="certificate-template.pdf"');
    }),
  );
  /** The form with each field's number printed in it, to check a mapping against. */
  router.get(
    "/ams/certificate-templates/:id/numbered",
    handle(async (req, res, actor) => {
      const { bytes } = await template(actor, parseAms(AmsId, req.params.id));
      const numbered = await processCertificatePdf(
        bytes,
        undefined,
        "numbered",
      );
      sendPdf(
        res,
        Buffer.from(numbered.bytes!),
        'inline; filename="certificate-template-numbered.pdf"',
      );
    }),
  );
  /** The filled PDF to look at. Nothing is saved. */
  router.post(
    "/ams/certificate-templates/:id/preview",
    handle(async (req, res, actor) => {
      mustPrepare(actor);
      const { fields } = parseAms(filling.pick({ fields: true }), req.body);
      const { bytes } = await template(actor, parseAms(AmsId, req.params.id));
      const filled = await processCertificatePdf(bytes, fields);
      sendPdf(
        res,
        Buffer.from(filled.bytes!),
        'inline; filename="certificate-preview.pdf"',
      );
    }),
  );

  /** The records a certificate is made from, unless they changed since they were read. */
  async function sources(
    actor: AmsActor,
    { accountId, policyIds }: { accountId: string; policyIds: string[] },
    input: Filling,
  ): Promise<Sources> {
    const repository = deps.repository();
    const [form, account, policies] = await Promise.all([
      template(actor, input.templateId),
      repository.get(actor.tenantId, "accounts", accountId),
      Promise.all(
        policyIds.map((id) => repository.get(actor.tenantId, "policies", id)),
      ),
    ]);
    const found = policies.filter(
      (policy): policy is AmsRecord<"policies"> =>
        Boolean(policy) && !policy!.archivedAt,
    );
    if (!account || account.archivedAt || found.length !== policies.length)
      throw new AmsError(
        409,
        "sources_unavailable",
        "The account or policy is unavailable. Review this request.",
      );
    if (
      account.version !== input.accountVersion ||
      input.policyVersions.length !== found.length ||
      found.some(
        (policy) =>
          !input.policyVersions.some(
            (read) => read.id === policy.id && read.version === policy.version,
          ),
      )
    )
      throw new AmsError(
        409,
        "certificate_sources_changed",
        "The account or policy changed while you filled the form. Refresh and prepare again.",
      );
    return { form, account, policies: found };
  }
  /** Files the finished PDF and attaches it to the certificate as a draft to review. */
  async function prepare(
    actor: AmsActor,
    commandId: string,
    certificate: AmsRecord<"certificates">,
    { form, account, policies }: Sources,
    input: Filling,
    pdf: Buffer,
    requestFingerprint: string,
  ) {
    const sha256 = fileHash(pdf);
    const storageKey = `ams-documents/${actor.tenantId}/${commandId}/${sha256}`;
    await deps.files.put(storageKey, pdf, "application/pdf");
    const uploaded = await service().createDocument(actor, {
      // An ID of its own keeps the preparation's receipt for the preparation.
      id: stepId(commandId, "pdf"),
      action: "create",
      kind: "documents",
      reason: "Generated certificate draft",
      data: {
        accountId: account.id,
        name: certificateFileName(certificate.data.holderName),
        mediaType: "application/pdf",
        bytes: pdf.length,
        sha256,
        storageKey,
        category: "certificate",
        description: `Generated from ${form.record.data.name} (${form.record.data.edition}); requires review before issuance.`,
      },
    });
    const document = uploaded.records.find((r) => r.kind === "documents")!;
    const result = await service().prepareCertificate(actor, {
      id: commandId,
      action: "certificate.prepare",
      kind: "certificates",
      recordId: certificate.id,
      expectedVersion: certificate.version,
      reason: "Generate draft for policy review; not issued or sent",
      data: {
        documentId: document.id,
        preparation: {
          formId: form.record.data.name,
          templateId: form.record.id,
          templateSha256: form.record.data.sha256,
          accountVersion: account.version,
          policyVersions: policies.map(({ id, version }) => ({ id, version })),
          fields: input.fields,
          ...(input.typed && { typed: input.typed }),
          requestFingerprint,
        },
      },
    });
    return {
      ...result,
      records: [...uploaded.records, ...result.records],
    } satisfies AmsCommandResult;
  }
  /**
   * An issued certificate's record can't be corrected, so it has to name the holder its
   * PDF does. Choosing a saved holder records the details on file at that moment.
   */
  const mustNameHolder = (request: Holder, onRecord: Holder) => {
    const details = ({ holderName, holderAddress, holderEmail }: Holder) => {
      const { line1, line2, city, state, postalCode } = holderAddress;
      return digest({
        holderName,
        holderEmail,
        address: [line1, line2, city, state, postalCode],
      });
    };
    if (details(request) !== details(onRecord))
      throw new AmsError(
        409,
        "certificate_sources_changed",
        "The saved holder changed while you filled the form. Refresh, check who the certificate is for, and prepare it again.",
      );
  };
  const rendered = async ({ form }: Sources, { fields }: Filling) =>
    Buffer.from((await processCertificatePdf(form.bytes, fields)).bytes!);
  async function unfinished(actor: AmsActor, id: string, expected: string) {
    const certificate = await deps
      .repository()
      .get(actor.tenantId, "certificates", id);
    if (!certificate || certificate.archivedAt)
      throw new AmsError(404, "not_found", "Certificate not found.");
    if (certificate.version !== expected)
      throw new AmsError(
        409,
        "stale_record",
        "Refresh and review this changed request.",
      );
    if (!["requested", "review"].includes(certificate.data.status))
      throw new AmsError(
        409,
        "certificate_finalized",
        "Create a reissue request for a finalized certificate.",
      );
    return certificate;
  }
  router.post(
    "/ams/certificates/:id/prepare",
    handle(async (req, res, actor) => {
      mustPrepare(actor);
      const certificateId = parseAms(AmsId, req.params.id);
      const { expectedVersion, ...input } = parseAms(
        filling.extend({ expectedVersion: version }),
        req.body,
      );
      const requestFingerprint = digest({
        operation: "prepare",
        certificateId,
        expectedVersion,
        ...input,
      });
      const prior = await replay(actor, input.commandId, requestFingerprint);
      if (prior) {
        res.json(prior);
        return;
      }
      const certificate = await unfinished(
        actor,
        certificateId,
        expectedVersion,
      );
      const from = await sources(actor, certificate.data, input);
      res.json(
        await prepare(
          actor,
          input.commandId,
          certificate,
          from,
          input,
          await rendered(from, input),
          requestFingerprint,
        ),
      );
    }),
  );
  /**
   * Makes a certificate in one go: the request, its PDF and, once a person has read that
   * PDF, its issuance. Whatever would stop it is checked before anything is saved. Each
   * step has an ID of its own, so sending the same thing again picks up where it stopped.
   */
  router.post(
    "/ams/certificates/make",
    handle(async (req, res, actor) => {
      mustPrepare(actor);
      const { certificate, request, reviewed, ...input } = parseAms(
        filling.extend({
          /** The request on file this finishes. */
          certificate: seen.optional(),
          request: AmsCertificateSchema.pick({
            accountId: true,
            policyIds: true,
            holderId: true,
            holderName: true,
            holderAddress: true,
            holderEmail: true,
            description: true,
            serviceId: true,
            ownerId: true,
            requestedDate: true,
          }),
          /** A person read this PDF and has the authority to issue it. */
          reviewed: z.literal(true).optional(),
        }),
        req.body,
      );
      const requestFingerprint = digest({
        operation: "certificate",
        certificate,
        request,
        reviewed,
        ...input,
      });
      const { commandId } = input;
      const draftId = stepId(commandId, "draft");
      let result: AmsCommandResult | null = await replay(
        actor,
        draftId,
        requestFingerprint,
      );
      if (!result) {
        const repository = deps.repository();
        const from = await sources(actor, request, input);
        if (!holderMatches(from.form.record.data, request, input.fields))
          throw new AmsError(
            422,
            "holder_mismatch",
            "The form names a different holder than the one entered. Correct the holder’s name and address, and the form follows.",
          );
        const { holderId } = request;
        const before = certificate
          ? await repository.get(actor.tenantId, "certificates", certificate.id)
          : null;
        if (holderId && holderId !== before?.data.holderId) {
          const holder = await repository.get(
            actor.tenantId,
            "certificateholders",
            holderId,
          );
          if (holder)
            mustNameHolder(request, {
              holderName: holder.data.name,
              holderAddress: holder.data.address,
              holderEmail: holder.data.email,
            });
        }
        const pdf = await rendered(from, input);
        if (reviewed) {
          const setup = await repository.get(
            actor.tenantId,
            "workspace",
            "agency",
          );
          const today = amsCalendarDate(
            new Date(),
            setup?.data.timeZone ||
              (await deps.timeZone?.(actor.tenantId).catch(() => null)) ||
              "UTC",
          );
          const ended = from.policies.find(
            ({ data }) => amsPolicyStatusAt(data, today) !== "active",
          );
          if (ended)
            throw new AmsError(
              422,
              "policy_not_active",
              `Policy ${ended.data.number} isn’t active today, so this certificate can’t be issued. Save it as a draft, or take the policy off.`,
            );
        }
        const saved = await service().execute(actor, {
          id: commandId,
          kind: "certificates",
          ...(certificate
            ? {
                action: "update",
                recordId: certificate.id,
                expectedVersion: certificate.version,
              }
            : { action: "create" }),
          data: request,
          reason: "Certificate details entered",
        });
        const record = saved.records.find(
          (row): row is AmsRecord<"certificates"> =>
            row.kind === "certificates",
        )!;
        mustNameHolder(request, record.data);
        result = await prepare(
          actor,
          draftId,
          record,
          from,
          input,
          pdf,
          requestFingerprint,
        );
      }
      if (!reviewed) {
        res.json(result);
        return;
      }
      const draft = result.records.find(
        (row): row is AmsRecord<"certificates"> => row.kind === "certificates",
      )!;
      const document = result.records.filter((row) => row.kind === "documents");
      const issued = await service().execute(actor, {
        id: stepId(commandId, "issue"),
        kind: "certificates",
        action: "certificate.issue",
        recordId: draft.id,
        expectedVersion: draft.version,
        data: { documentId: draft.data.documentId, reviewed: true },
        reason: "Reviewed final PDF and issued policy evidence",
      });
      res.json({
        ...issued,
        records: [...document, ...issued.records],
      } satisfies AmsCommandResult);
    }),
  );
  router.get(
    "/ams/certificates/:id/email-draft",
    handle(async (req, res, actor) => {
      const certificate = await deps
        .repository()
        .get(actor.tenantId, "certificates", parseAms(AmsId, req.params.id));
      if (!certificate || certificate.archivedAt)
        throw new AmsError(404, "not_found", "Certificate not found.");
      if (
        certificate.data.status !== "issued" ||
        !certificate.data.documentId ||
        !certificate.data.holderEmail
      )
        throw new AmsError(
          409,
          "delivery_not_ready",
          "Issue the certificate and set a holder email before preparing an email draft.",
        );
      const document = await deps
        .repository()
        .get(actor.tenantId, "documents", certificate.data.documentId);
      if (
        !document ||
        document.archivedAt ||
        !document.data.storageKey.startsWith(`ams-documents/${actor.tenantId}/`)
      )
        throw new AmsError(404, "not_found", "Certificate PDF unavailable.");
      const bytes = await deps.files.get(document.data.storageKey);
      if (
        fileHash(bytes) !== document.data.sha256 ||
        bytes.length !== document.data.bytes
      )
        throw new AmsError(
          409,
          "document_integrity_failure",
          "The PDF does not match the issued document.",
        );
      const boundary = `openams_${certificate.id}`;
      const base64 = (b: Buffer) =>
        b
          .toString("base64")
          .match(/.{1,76}/g)!
          .join("\r\n");
      const body = [
        `To: ${certificate.data.holderEmail}`,
        `Subject: =?UTF-8?B?${Buffer.from(`Certificate for ${certificate.data.holderName}`).toString("base64")}?=`,
        "X-Unsent: 1",
        "MIME-Version: 1.0",
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        "Content-Transfer-Encoding: base64",
        "",
        base64(
          Buffer.from(
            "Please find the reviewed certificate attached. Refer to the attached document and policy terms.\n",
          ),
        ),
        `--${boundary}`,
        'Content-Type: application/pdf; name="certificate.pdf"',
        'Content-Disposition: attachment; filename="certificate.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        base64(bytes),
        `--${boundary}--`,
        "",
      ].join("\r\n");
      res.setHeader("Content-Type", "message/rfc822");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="certificate-email-draft.eml"',
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(body);
    }),
  );
}
