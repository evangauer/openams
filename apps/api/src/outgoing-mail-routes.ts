import type { Request, RequestHandler, Response, Router } from "express";
import { z } from "zod";
import { AmsId, type AmsActor } from "@openams/contracts";
import {
  EmailTemplateInput,
  OutgoingDraftInput,
  type OutgoingMail,
} from "./outgoing-mail.js";
import { parseAms } from "./service.js";

const provider = z.enum(["gmail", "microsoft365"]);
const revision = z.object({ expectedRevision: z.number().int().min(1) }).strict();

export function mountOutgoingMailRoutes(
  router: Router,
  mail: OutgoingMail,
  handle: (
    action: (
      request: Request,
      response: Response,
      actor: AmsActor,
    ) => Promise<void>,
  ) => RequestHandler,
) {
  const id = (request: Request) => parseAms(AmsId, request.params.id);
  router.get(
    "/ams/outgoing-mail",
    handle(async (_request, response, actor) => {
      response.json(await mail.list(actor));
    }),
  );
  router.post(
    "/ams/outgoing-mail",
    handle(async (request, response, actor) => {
      response.json(
        await mail.saveDraft(actor, parseAms(OutgoingDraftInput, request.body)),
      );
    }),
  );
  router.post(
    "/ams/outgoing-mail/connect",
    handle(async (request, response, actor) => {
      const input = parseAms(z.object({ provider }).strict(), request.body);
      response.json(await mail.connect(actor, input.provider));
    }),
  );
  router.post(
    "/ams/outgoing-mail/templates",
    handle(async (request, response, actor) => {
      response.json(
        await mail.saveTemplate(actor, parseAms(EmailTemplateInput, request.body)),
      );
    }),
  );
  router.post(
    "/ams/outgoing-mail/templates/:id/remove",
    handle(async (request, response, actor) => {
      const input = parseAms(revision, request.body);
      response.json(
        await mail.removeTemplate(actor, id(request), input.expectedRevision),
      );
    }),
  );
  router.post(
    "/ams/outgoing-mail/senders/:id/signature",
    handle(async (request, response, actor) => {
      const input = parseAms(
        revision.extend({ signature: z.string().trim().max(2000) }),
        request.body,
      );
      response.json(
        await mail.signature(
          actor,
          id(request),
          input.expectedRevision,
          input.signature,
        ),
      );
    }),
  );
  router.post(
    "/ams/outgoing-mail/senders/:id/disconnect",
    handle(async (request, response, actor) => {
      const input = parseAms(revision, request.body);
      response.json(
        await mail.disconnect(actor, id(request), input.expectedRevision),
      );
    }),
  );
  router.get(
    "/ams/outgoing-mail/:id/draft",
    handle(async (request, response, actor) => {
      const bytes = await mail.download(actor, id(request));
      response.setHeader("Content-Type", "message/rfc822");
      response.setHeader(
        "Content-Disposition",
        'attachment; filename="email-draft.eml"',
      );
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.send(bytes);
    }),
  );
  router.post(
    "/ams/outgoing-mail/:id/send",
    handle(async (request, response, actor) => {
      const input = parseAms(
        revision.extend({ senderId: AmsId, from: z.string().email().max(320) }),
        request.body,
      );
      response.json(await mail.send(actor, id(request), input));
    }),
  );
  router.post(
    "/ams/outgoing-mail/:id/resolve",
    handle(async (request, response, actor) => {
      const input = parseAms(revision.extend({ sent: z.boolean() }), request.body);
      response.json(
        await mail.resolve(actor, id(request), input.expectedRevision, input.sent),
      );
    }),
  );
  router.post(
    "/ams/outgoing-mail/:id/file",
    handle(async (request, response, actor) => {
      parseAms(z.object({}).strict(), request.body);
      response.json(await mail.file(actor, id(request)));
    }),
  );
  router.post(
    "/ams/outgoing-mail/:id/discard",
    handle(async (request, response, actor) => {
      const input = parseAms(revision, request.body);
      response.json(
        await mail.discard(actor, id(request), input.expectedRevision),
      );
    }),
  );
}
