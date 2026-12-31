import { zipSync } from "fflate";
import type { Request, Response, RequestHandler, Router } from "express";
import {
  AmsId,
  AmsPrepareSubmissionSchema,
  AmsSubmissionReviewSchema,
  amsCanWrite,
  type AmsActor,
} from "@openams/contracts";
import { AmsError, digest } from "./repository.js";
import type { AmsRouterDependencies } from "./routes.js";
import { parseAms, type AmsService } from "./service.js";
import { fileHash } from "./files.js";
import { documentCopy } from "./document-copy.js";
import {
  MAX_PACKET_BYTES,
  reviewSubmission,
} from "./submission-preparation.js";
import { renderSubmission } from "./submission-pdf.js";

type Handle = (
  action: (req: Request, res: Response, actor: AmsActor) => Promise<void>,
) => RequestHandler;

export function mountSubmissionRoutes(
  router: Router,
  deps: AmsRouterDependencies,
  handle: Handle,
  service: () => AmsService,
) {
  const rendering = new Set<string>();
  function requireProducer(actor: AmsActor) {
    if (
      !amsCanWrite(actor.role, "opportunities") ||
      !amsCanWrite(actor.role, "documents")
    )
      throw new AmsError(
        403,
        "permission_denied",
        "Your role cannot prepare submission documents.",
      );
  }

  router.post(
    "/ams/opportunities/:id/review",
    handle(async (req, res, actor) => {
      requireProducer(actor);
      const id = parseAms(AmsId, req.params.id);
      const input = parseAms(AmsSubmissionReviewSchema, req.body);
      const { preview, reviewHash, form } = await reviewSubmission(
        deps.repository(),
        deps.files,
        actor.tenantId,
        id,
        input,
        () => deps.workspaceName(actor.tenantId),
      );
      res
        .set("Cache-Control", "private, no-store")
        .json({
          preview,
          reviewHash,
          ...(form && { formPdf: form.pdf.toString("base64") }),
        });
    }),
  );

  router.post(
    "/ams/opportunities/:id/prepare",
    handle(async (req, res, actor) => {
      requireProducer(actor);
      const tenant = actor.tenantId;
      const id = parseAms(AmsId, req.params.id);
      const input = parseAms(AmsPrepareSubmissionSchema, req.body);
      const { commandId, selection, expectedVersion } = input;
      const repository = deps.repository();
      const requestFingerprint = digest({ id, input });
      const receipt = await repository.transact(tenant, (tx) =>
        tx.receipt(commandId),
      );
      if (receipt) {
        if (
          receipt.actorId !== actor.userId ||
          receipt.result.audit.action !== "opportunity.prepare" ||
          receipt.result.audit.details.requestFingerprint !== requestFingerprint
        )
          throw new AmsError(
            409,
            "idempotency_conflict",
            "This request identifier was already used for another change.",
          );
        res.json({ ...receipt.result, replayed: true });
        return;
      }

      // Keep bounded buffers for the PDF, the originals and the finished archive.
      if (rendering.has(tenant) || rendering.size >= 2)
        throw new AmsError(
          503,
          "preparation_busy",
          "Another packet is being prepared. Retry shortly.",
        );
      rendering.add(tenant);
      try {
        const {
          preview,
          form,
          reviewHash,
          files,
          accountId,
          staySource,
          linkedQuote,
          accountVersion,
          workspaceVersion,
          deal,
        } = await reviewSubmission(
          repository,
          deps.files,
          tenant,
          id,
          { selection, expectedVersion },
          () => deps.workspaceName(tenant),
        );
        if (reviewHash !== input.reviewHash)
          throw new AmsError(
            409,
            "review_changed",
            "The reviewed content changed. Review the latest version before filing.",
          );
        const pdf =
          form?.pdf ?? (await renderSubmission(preview, deal.revision));
        const entries: Record<string, Uint8Array> = { "Application.pdf": pdf };
        let packed = pdf.length;
        for (const [index, file] of files.entries()) {
          const bytes = await deps.files.get(file.data.storageKey);
          if (
            bytes.length !== file.data.bytes ||
            fileHash(bytes) !== file.data.sha256
          )
            throw new AmsError(
              409,
              "document_integrity_failure",
              "An attachment does not match the saved file. Review it before preparing this packet.",
            );
          // A carrier often can't open an iPhone photo, so the packet holds a JPEG of it.
          const copy = await documentCopy(file.data, bytes, "jpeg");
          packed += copy.bytes.length;
          if (packed > MAX_PACKET_BYTES) break;
          entries[preview.attachments[index].name] = copy.bytes;
        }
        const photos = preview.attachments.filter((item) => item.jpegOf).length;
        const bytes = files.length
          ? Buffer.from(zipSync(entries, { level: 0 }))
          : pdf;
        if (packed > MAX_PACKET_BYTES || bytes.length > MAX_PACKET_BYTES)
          throw new AmsError(
            413,
            "packet_size",
            photos
              ? "Keep the complete packet under 20 MB. The JPEG copies of iPhone photos can be larger than the photos themselves."
              : "Keep the complete packet under 20 MB.",
          );
        const mediaType = files.length ? "application/zip" : "application/pdf";
        const sha256 = fileHash(bytes);
        const storageKey = `ams-documents/${tenant}/${commandId}/${sha256}`;
        const label = form
          ? form.title.replace(/[^a-zA-Z0-9 ._-]/g, "-")
          : selection.type === "application"
            ? "Application"
            : "Quote comparison";
        const suffix = [preview.line, preview.market]
          .filter(Boolean)
          .join(" - ")
          .replace(/[^a-zA-Z0-9 ._-]/g, "_")
          .slice(0, 100);
        const name = `${label} - ${suffix} - ${preview.year} - r${deal.revision}-${reviewHash.slice(0, 8)}.${files.length ? "zip" : "pdf"}`;
        const marketIds =
          selection.type === "comparison"
            ? [...(linkedQuote ? [linkedQuote.marketId] : []), ...selection.options.map((o) => o.marketId)]
            : selection.type === "application" && selection.marketId
              ? [selection.marketId]
              : [];
        // As with uploaded documents, the immutable object becomes accessible
        // only after the transaction confirms the source versions and files.
        await deps.files.put(storageKey, bytes, mediaType);
        const result = await service().fileOpportunityOutput(actor, {
          action: "opportunity.prepare",
          kind: "opportunities",
          recordId: id,
          id: commandId,
          expectedVersion,
          reason:
            "Reviewed and prepared an opportunity document for manual delivery.",
          data: {
            requestFingerprint,
            accountVersion,
            workspaceVersion,
            document: {
              name,
              accountId,
              bytes: bytes.length,
              mediaType,
              sha256,
              storageKey,
              category:
                selection.type === "comparison" ? "other" : "application",
              description: `${label} for ${deal.data.title}, opportunity revision ${deal.revision}. ${photos ? `Includes ${photos === 1 ? "a JPEG copy of 1 iPhone photo" : `JPEG copies of ${photos} iPhone photos`}. ` : ""}Prepared only.`,
              submissionOutput: {
                opportunityId: id,
                sourceRevision: deal.revision,
                ...(form && { form: form.origin }),
                ...(selection.type === "comparison" && {
                  comparison: {
                    applicant: preview.applicant,
                    options: [
                      ...(linkedQuote ? [linkedQuote] : []),
                      ...selection.options.map(
                      ({ marketId, terms, months }) => ({
                        marketId,
                        terms,
                        ...(months !== null && { months }),
                      }),
                    ),
                    ],
                  },
                }),
                type: selection.type,
                marketIds,
                attachmentIds: files.map((f) => f.id),
                reviewHash,
              },
            },
          },
        }, staySource);
        res.status(result.replayed ? 200 : 201).json(result);
      } finally {
        rendering.delete(tenant);
      }
    }),
  );
}
