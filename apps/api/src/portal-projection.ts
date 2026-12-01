import type { PortalRequest } from "@openams/contracts";

/** Apply to snapshots AND idempotent mutation responses; a retry can include later notes. */
export function clientPortalRequest(request: PortalRequest): PortalRequest {
  return {
    id: request.id,
    accountId: request.accountId,
    clientName: request.clientName,
    kind: request.kind,
    title: request.title,
    body: request.body,
    policyId: request.policyId,
    status: request.status,
    ownerId: request.ownerId,
    version: request.version,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    messages: request.messages
      .filter((message) =>
        ["client", "team", "event"].includes(message.audience),
      )
      .map(({ id, author, audience, body, at, attachments }) => ({
        id,
        author,
        audience,
        body,
        at,
        // Files sent with a client-visible message were shared when it was saved.
        ...(attachments?.length
          ? {
              attachments: attachments.map(({ id, name, bytes }) => ({
                id,
                name,
                bytes,
              })),
            }
          : {}),
      })),
  };
}
