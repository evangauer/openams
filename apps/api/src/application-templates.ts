import express, {
  type Request,
  type Response,
  type RequestHandler,
  type Router,
} from "express";
import { z } from "zod";
import {
  applicationNumber,
  applicationEdition,
  applicationTemplate,
  amsCanWrite,
  AmsId,
  type AmsActor,
} from "@openams/contracts";
import { processCertificatePdf } from "./certificate-renderer.js";
import { applicationBytes } from "./application-preparation.js";
import { fileHash } from "./files.js";
import { AmsError, digest } from "./repository.js";
import { parseAms, type AmsService } from "./service.js";
import type { AmsRouterDependencies } from "./routes.js";

export function mountApplicationTemplates(
  router: Router,
  deps: AmsRouterDependencies,
  handle: (
    action: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
  ) => RequestHandler,
  service: () => AmsService,
) {
  router.post(
    "/ams/application-templates",
    express.raw({ type: "application/octet-stream", limit: "5mb" }),
    handle(async (req, res, actor) => {
      if (!amsCanWrite(actor.role, "applicationtemplates"))
        throw new AmsError(
          403,
          "permission_denied",
          "Only a manager or administrator can add editions.",
        );
      const { commandId, number, edition } = parseAms(
        z
          .object({
            commandId: z.uuid(),
            number: applicationNumber,
            edition: applicationEdition,
            authorized: z.literal("true"),
          })
          .strict(),
        req.query,
      );
      const pdf: unknown = req.body;
      if (!Buffer.isBuffer(pdf))
        throw new AmsError(
          415,
          "binary_required",
          "Upload a blank fillable PDF.",
        );
      const sha256 = fileHash(pdf);
      const requestFingerprint = digest({ commandId, number, edition, sha256 });
      const tenant = actor.tenantId;
      const prior = await deps
        .repository()
        .transact(tenant, (tx) => tx.receipt(commandId));
      if (prior) {
        if (
          prior.actorId !== actor.userId ||
          prior.result.records[0]?.kind !== "applicationtemplates" ||
          prior.result.audit.details.requestFingerprint !== requestFingerprint
        )
          throw new AmsError(
            409,
            "idempotency_conflict",
            "This upload identifier was already used.",
          );
        res.json({ ...prior.result, replayed: true });
        return;
      }
      const inspected = await processCertificatePdf(pdf, undefined, true);
      const storageKey = `ams-documents/${tenant}/applications/${commandId}/${sha256}`;
      const data = parseAms(applicationTemplate, {
        number,
        edition,
        storageKey,
        sha256,
        bytes: Buffer.byteLength(pdf),
        requestFingerprint,
        fields: inspected.fields.map((f) => ({
          key: f.pdfKey,
          page: f.page,
          ...(f.required && { required: true }),
          ...(f.protected && { protected: true }),
          ...(f.type === "checkbox"
            ? { checkbox: true }
            : {
                ...(f.multiline && { multiline: true }),
                ...(f.maxLength < 4000 && { limit: f.maxLength }),
              }),
        })),
      });
      if (Buffer.byteLength(JSON.stringify(data)) > 100_000)
        throw new AmsError(
          413,
          "template_size",
          "This edition has too much field metadata to map.",
        );
      await deps.files.put(storageKey, pdf, "application/pdf");
      const result = await service().registerPdfTemplate(actor, {
        id: commandId,
        action: "create",
        kind: "applicationtemplates",
        reason: "Uploaded an authorized blank application for mapping.",
        data,
      });
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );
  router.get(
    "/ams/application-templates/:id/content",
    handle(async (req, res, actor) => {
      const template = await deps
        .repository()
        .get(
          actor.tenantId,
          "applicationtemplates",
          parseAms(AmsId, req.params.id),
        );
      if (!template)
        throw new AmsError(404, "not_found", "Application template not found.");
      if (
        !amsCanWrite(actor.role, "applicationtemplates") &&
        (!template.data.approval || !amsCanWrite(actor.role, "opportunities"))
      )
        throw new AmsError(
          403,
          "permission_denied",
          "This edition is unavailable.",
        );
      const bytes = await applicationBytes(
        deps.files,
        actor.tenantId,
        template,
      );
      res
        .set({
          "Cache-Control": "private, no-store",
          "Content-Disposition": 'attachment; filename="Blank-application.pdf"',
        })
        .type("application/pdf")
        .send(bytes);
    }),
  );
}
