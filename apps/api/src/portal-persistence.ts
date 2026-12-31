import type {
  PortalAttachment,
  PortalBrand,
  PortalGrant,
  PortalGrantRow,
  PortalNotificationSettings,
  PortalRequest,
} from "@openams/contracts";

import { AmsError } from "./repository.js";

export const portalServiceMember = (member: {
  active: boolean;
  role: string;
}) => member.active && ["admin", "manager", "member"].includes(member.role);

/** Application-facing storage contract. Hosting and local evaluation supply adapters. */
export type PortalAccess = PortalGrant & { tenantId: string };
export type PortalUpdate = {
  id: string;
  version: number;
  body: string;
  status?: PortalRequest["status"];
  ownerId?: string | null;
  internal?: true;
  /** Verified documents; each must belong to the request's account. */
  attachments?: (PortalAttachment & { accountId: string })[];
};
/** What a message keeps of the files sent with it, once they match the request's account. */
export function portalAttachments(
  command: PortalUpdate,
  accountId: string,
): { attachments: PortalAttachment[] } | Record<string, never> {
  if (!command.attachments?.length) return {};
  if (command.attachments.some((file) => file.accountId !== accountId))
    throw new AmsError(
      422,
      "attachment_account",
      "Attach a file that belongs to this request's account.",
    );
  return {
    attachments: command.attachments.map(({ id, name, bytes }) => ({
      id,
      name,
      bytes,
    })),
  };
}
/** A checked file a client sent to one of their conversations. */
export type PortalClientFile = PortalAttachment & {
  accountId: string;
  /** The upload's ID. It becomes the message's, so sending it again adds nothing. */
  messageId: string;
};
/**
 * Adds a client's file to their conversation as its own message and returns the request
 * to the team's queue, as a client's reply does. False when that message is already there.
 */
export function addClientFile(
  request: PortalRequest,
  file: PortalClientFile,
  author: string,
  at: string,
  eventId: string,
): boolean {
  if (file.accountId !== request.accountId)
    throw new AmsError(
      422,
      "attachment_account",
      "Attach a file that belongs to this request's account.",
    );
  if (request.messages.some((message) => message.id === file.messageId))
    return false;
  request.messages.push({
    id: file.messageId,
    author,
    audience: "client",
    body: "Sent a file.",
    at,
    attachments: [{ id: file.id, name: file.name, bytes: file.bytes }],
  });
  if (request.status !== "open") {
    request.messages.push({
      id: eventId,
      body: "Status changed to open.",
      author,
      audience: "event",
      at,
    });
    request.status = "open";
  }
  request.version++;
  request.updatedAt = at;
  if (
    request.messages.length > 500 ||
    Buffer.byteLength(JSON.stringify(request)) > 256 * 1024
  )
    throw new AmsError(
      422,
      "conversation_full",
      "Start a new request to continue this conversation.",
    );
  return true;
}
/** How a client's file is filed on the account: sent in a conversation, or on its own. */
export const clientUploadFiling = (conversation: boolean) =>
  conversation
    ? ({
        category: "correspondence",
        description: "Sent by a client in a client portal conversation.",
      } as const)
    : ({
        category: "other",
        description: "Uploaded by a client through the portal.",
      } as const);
export type PortalListOptions = {
  accountId?: string;
  after?: string;
  limit?: number;
};
/** Single-field ordering remains deterministic when several updates share a timestamp. */
export const portalActivityKey = (
  request: Pick<PortalRequest, "id" | "updatedAt">,
) => request.updatedAt + "_" + request.id;

export interface PortalPersistence {
  conversation(tenant: string, id: string): Promise<PortalRequest | null>;
  inboxPage(
    tenant: string,
    cursor?: string,
  ): Promise<{ items: PortalRequest[]; nextCursor: string | null }>;
  list<T>(
    tenant: string,
    bucket: "requests" | "grants" | "shares",
    options?: PortalListOptions,
  ): Promise<T[]>;
  grantPage(
    tenant: string,
    options: PortalListOptions & { email?: string },
  ): Promise<{ items: PortalGrantRow[]; nextCursor: string | null }>;
  shared(tenant: string, id: string): Promise<boolean>;
  invite(
    tenant: string,
    actor: string,
    data: Pick<PortalGrant, "accountId" | "name" | "email"> & {
      reissueGrantId?: string;
    },
  ): Promise<{ grant: PortalGrant; token: string }>;
  exchange(token: string): Promise<string>;
  authenticate(token: string): Promise<PortalAccess>;
  logout(token: string): Promise<void>;
  recordAccess(
    tenant: string,
    actor: string,
    action: "document_download" | "account_export",
    target: string,
  ): Promise<void>;
  revoke(tenant: string, actor: string, id: string): Promise<void>;
  share(
    tenant: string,
    actor: string,
    id: string,
    shared: boolean,
    accountId?: string,
  ): Promise<void>;
  create(
    tenant: string,
    actor: string,
    request: PortalRequest,
  ): Promise<PortalRequest>;
  update(
    tenant: string,
    actor: string,
    accountId: string | null,
    id: string,
    command: PortalUpdate,
    name: string,
  ): Promise<PortalRequest>;
  /** Adds a client's checked file to one of their account's conversations. */
  sendFile(
    tenant: string,
    actor: string,
    accountId: string,
    id: string,
    file: PortalClientFile,
    name: string,
  ): Promise<PortalRequest>;
}

/** Verified by the identity adapter; never accepted from an HTTP request as claims. */
export type PortalPrincipal = {
  subject: string;
  issuer: string;
  email: string;
  authTime: number;
  secondFactor: boolean;
};
export interface HostedPortalIdentity {
  session(
    tenantId: string,
    input: { idToken: string; invitation?: string; grantId?: string },
    appCheckToken?: string,
  ): Promise<string>;
  accounts(token: string): Promise<PortalAccess[]>;
  switchAccount(token: string, grantId: string): Promise<string>;
}

export interface PortalSites {
  resolve(
    site: string,
  ): Promise<{ tenantId: string; brand: PortalBrand } | null>;
  get(tenant: string): Promise<PortalBrand | null>;
  save(tenant: string, actor: string, brand: PortalBrand): Promise<PortalBrand>;
  notifications(tenant: string): Promise<PortalNotificationSettings>;
  saveNotifications(
    tenant: string,
    actor: string,
    settings: PortalNotificationSettings,
  ): Promise<PortalNotificationSettings>;
}
