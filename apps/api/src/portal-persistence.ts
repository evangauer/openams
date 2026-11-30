import type {
  PortalAttachment,
  PortalBrand,
  PortalGrant,
  PortalRequest,
} from "@openams/contracts";

import { AmsError } from "./repository.js";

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
export type PortalListOptions = {
  accountId?: string;
  after?: string;
  limit?: number;
};
export interface PortalPersistence {
  list<T>(
    tenant: string,
    bucket: "requests" | "grants" | "shares",
    options?: PortalListOptions,
  ): Promise<T[]>;
  shared(tenant: string, id: string): Promise<boolean>;
  invite(
    tenant: string,
    actor: string,
    data: Pick<PortalGrant, "accountId" | "name" | "email">,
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
}
