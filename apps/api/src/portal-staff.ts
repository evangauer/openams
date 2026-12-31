import { z } from "zod";
import {
  AmsId,
  type AmsActor,
  type AmsRecord,
  type PortalGrant,
  type PortalGrantRow,
  type PortalSnapshot,
  type PortalStaffPage,
} from "@openams/contracts";
import type { PortalDependencies } from "./portal-routes.js";
import { portalServiceMember } from "./portal-persistence.js";
import { AmsError } from "./repository.js";
import { parseAms } from "./service.js";

export function grantRow(
  grant: PortalGrant,
  accepted: boolean,
  now: Date,
  invitationDeadline?: string,
): PortalGrantRow {
  const inviteExpiresAt =
    invitationDeadline ??
    new Date(Date.parse(grant.createdAt) + 86400000).toISOString();
  const at = now.toISOString();
  const state = grant.revokedAt
    ? "revoked"
    : grant.expiresAt <= at
      ? "grant_expired"
      : accepted
        ? "accepted"
        : inviteExpiresAt <= at
          ? "invite_expired"
          : "pending";
  return { ...grant, state, inviteExpiresAt };
}

const querySchema = z
  .object({
    cursor: z.string().min(1).max(500).optional(),
    email: z.email().max(254).optional(),
    accountId: AmsId.optional(),
    requestId: AmsId.optional(),
    query: z.string().trim().max(200).optional(),
  })
  .strict();
const sectionSchema = z.enum([
  "access",
  "accounts",
  "inbox",
  "documents",
  "selfservice",
  "settings",
  "delivery",
]);
const staffAccount = (r: AmsRecord<"accounts">) => ({
  id: r.id,
  name: r.data.name,
  email: "",
  address: "",
  phone: "",
});
const active = (r: AmsRecord<"accounts"> | null): r is AmsRecord<"accounts"> =>
  Boolean(
    r && !r.archivedAt && r.data.status !== "archived" && !r.data.consolidation,
  );

export async function staffPage(
  deps: PortalDependencies,
  actor: AmsActor,
  sectionName: unknown,
  query: unknown,
  portal: PortalSnapshot["portal"],
): Promise<PortalStaffPage> {
  const section = parseAms(sectionSchema, sectionName);
  const {
    cursor,
    accountId,
    email,
    query: search,
    requestId,
  } = parseAms(querySchema, query);
  const tenant = actor.tenantId;
  const page: PortalStaffPage = {
    portal,
    actor: { name: actor.name, role: actor.role },
    client: null,
    agencyName: "",
    accounts: [],
    policies: [],
    documents: [],
    grants: [],
    members: [],
    requests: [],
    nextCursor: null,
  };
  if (section === "settings") {
    if (actor.role !== "admin")
      throw new AmsError(
        403,
        "permission_denied",
        "An agency administrator manages portal settings.",
      );
    if (deps.hosted) {
      const [settings, members, readOnly] = await Promise.all([
        deps.hosted.sites.notifications(tenant),
        deps.members(tenant),
        portal?.readOnly ??
          deps.hosted.access(tenant).then((s) => s !== "active"),
      ]);
      page.notifications = {
        settings,
        mailEnabled: Boolean(deps.mail),
        readOnly,
        members: members
          .filter(portalServiceMember)
          .map(({ id, name, email, role }) => ({ id, name, email, role })),
      };
    }
    return page;
  }
  if (section === "delivery") return page;
  if (section === "accounts") {
    const result = await deps.repository.list(tenant, "accounts", {
      limit: 30,
      includeArchived: "false",
      query: search,
      cursor,
    });
    page.accounts = result.items.filter(active).map(staffAccount);
    page.nextCursor = result.nextCursor;
    return page;
  }
  let ids: string[];
  if (section === "selfservice") {
    // The page starts with accounts whose clients can open the portal, the latest
    // invited first. Any other account is found by searching "accounts".
    const { items } = await deps.store.grantPage(tenant, {});
    ids = items
      .filter((g) => g.state === "accepted" || g.state === "pending")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((g) => g.accountId);
  } else if (section === "access") {
    if (!["admin", "manager"].includes(actor.role))
      throw new AmsError(
        403,
        "permission_denied",
        "An administrator or manager reviews client access.",
      );
    const grants = await deps.store.grantPage(tenant, {
      after:
        cursor &&
        parseAms(
          z
            .string()
            .regex(/^(?:legacy:[A-Za-z0-9_-]{0,128}|[A-Za-z0-9_-]{1,128})$/),
          cursor,
        ),
      accountId,
      email: email?.toLowerCase(),
    });
    page.grants = grants.items;
    page.nextCursor = grants.nextCursor;
    ids = page.grants.map((g) => g.accountId);
  } else if (section === "documents") {
    const docs = await deps.repository.list(tenant, "documents", {
      limit: 25,
      includeArchived: "false",
      order: "recent",
      cursor,
      accountId,
    });
    page.nextCursor = docs.nextCursor;
    page.documents = await Promise.all(
      docs.items.map(async ({ id, data, createdAt }) => ({
        id,
        accountId: data.accountId,
        policyId: data.policyId,
        name: data.name,
        category: data.category,
        bytes: data.bytes,
        createdAt,
        shared: await deps.store.shared(tenant, id),
      })),
    );
    page.pendingUploads = await deps.uploads?.list(tenant, accountId);
    ids = [...page.documents, ...(page.pendingUploads ?? [])].map(
      (r) => r.accountId,
    );
  } else {
    if (requestId) {
      const request = await deps.store.conversation(tenant, requestId);
      if (!request)
        throw new AmsError(404, "not_found", "This request is not available.");
      page.requests = [request];
      page.pendingUploads = (
        await deps.uploads?.list(tenant, request.accountId)
      )?.filter((upload) => upload.requestId === requestId);
    } else {
      const result = await deps.store.inboxPage(tenant, cursor);
      // The staff table needs the title and status. Conversation bodies and
      // attachments load only when a staff member opens that request.
      page.requests = result.items.map((r) => ({
        ...r,
        body: "",
        messages: [],
      }));
      page.nextCursor = result.nextCursor;
    }
    page.members = (await deps.members(tenant))
      .filter(portalServiceMember)
      .map(({ id, name, role }) => ({ id, name, role }));
    ids = page.requests.map((r) => r.accountId);
    const selected = requestId ? page.requests[0] : undefined;
    if (selected?.policyId) {
      const policy = await deps.repository.get(
        tenant,
        "policies",
        selected.policyId,
      );
      if (
        policy &&
        !policy.archivedAt &&
        policy.data.accountId === selected.accountId
      ) {
        const d = policy.data;
        page.policies = [
          {
            id: policy.id,
            accountId: selected.accountId,
            line: d.line,
            number: d.number,
            carrier: d.carrier,
            effectiveDate: d.effectiveDate,
            expirationDate: d.expirationDate,
            status: d.status,
            premiumCents: d.premiumCents,
            billing: d.billing,
            coverages: d.coverages,
          },
        ];
      }
    }
  }
  const accounts = await Promise.all(
    [...new Set(ids)].map((id) => deps.repository.get(tenant, "accounts", id)),
  );
  page.accounts = accounts.filter(active).map(staffAccount);
  const visible = new Set(page.accounts.map((a) => a.id));
  page.documents = page.documents.filter((d) => visible.has(d.accountId));
  page.requests = page.requests.filter((r) => visible.has(r.accountId));
  page.pendingUploads = page.pendingUploads?.filter((r) =>
    visible.has(r.accountId),
  );
  page.policies = page.policies.filter((r) => visible.has(r.accountId));
  return page;
}
