import { PortalStore } from "./portal-store.js";
import type { AmsDemoInfo } from "./local-demo.js";
import type { AmsRepository } from "./repository.js";
import { AmsService } from "./service.js";
import type { AmsMember, PortalBrand, PortalRequest } from "@openams/contracts";
import { createHash } from "node:crypto";
import { declarations } from "./demo-documents.js";
import { renderDemoPdf } from "./demo-files.js";
import { verifiedFile, type AmsFiles } from "./files.js";
import { portalDemoLogo } from "./portal-demo-logo.js";

/**
 * How the fictional agency presents itself to clients in the local evaluation, in the
 * same shape an agency publishes for a hosted portal. Its addresses are not reachable.
 */
export function portalDemoBrand(agencyName: string): PortalBrand {
  const name = agencyName.replace(/\s*·\s*Demo$/, "").trim() || "Harbor Agency";
  return {
    site: "harbor-agency",
    name,
    shortName: name.slice(0, 24),
    accent: "saffron",
    logo: portalDemoLogo,
    supportEmail: "hello@harbor.example.test",
    supportPhone: "555-0100",
    privacyUrl: "https://harbor.example.test/privacy",
    termsUrl: "https://harbor.example.test/terms",
    published: true,
    version: 0,
  };
}

/** Fictional local starter conversations. Run once per demo; never reset user work. */
export async function seedPortalDemo(
  store: PortalStore,
  repository: AmsRepository,
  files: AmsFiles,
  info: AmsDemoInfo,
  members: AmsMember[],
) {
  const id = "b8cc7b6a-4faa-488f-a7fb-4e7d8cb8da01";
  if (
    (await store.list<PortalRequest>(info.tenantId, "requests")).some(
      (r) => r.id === id,
    )
  ) {
    await seedPortalDocuments(store, repository, files, info, members);
    return;
  }
  const now = new Date().toISOString();
  const owner = members.find((m) => m.role === "manager")!;
  const actor = {
    tenantId: info.tenantId,
    userId: members.find((m) => m.role === "admin")!.id,
    name: "Alex Morgan",
    role: "admin" as const,
  };
  const policy = await repository.get(info.tenantId, "policies", info.policyId);
  if (policy) {
    const service = new AmsService({
      repository,
      members: async () => members,
    });
    for (const p of [
      {
        id: "6b129eec-79ea-470b-adc0-e3654c5da701",
        line: "Workers compensation",
        number: "DEMO-WC-2048",
        carrier: "Adirondack Comp Group",
        premiumCents: 420000,
        coverages: [
          { name: "Workers compensation", limit: "Statutory", deductible: "" },
        ],
      },
      {
        id: "6b129eec-79ea-470b-adc0-e3654c5da702",
        line: "Commercial auto",
        number: "DEMO-CA-3096",
        carrier: "Lakeshore Mutual",
        premiumCents: 310000,
        coverages: [
          {
            name: "Combined single limit",
            limit: "$1,000,000",
            deductible: "$1,000",
          },
        ],
      },
    ]) {
      const { id: commandId, ...data } = p;
      const created = await service.execute(actor, {
        id: commandId,
        kind: "policies",
        action: "create",
        reason: "Fictional local portal fixture",
        data: {
          ...data,
          accountId: info.accountId,
          effectiveDate: policy.data.effectiveDate,
          expirationDate: policy.data.expirationDate,
        },
      });
      const draft = created.records[0];
      await service.execute(actor, {
        id: commandId.replace("470b", "470c"),
        kind: "policies",
        action: "policy.issue",
        recordId: draft.id,
        expectedVersion: draft.version,
        data: { sourceReference: "Fictional local portal fixture" },
      });
    }
  }
  const make = (
    id: string,
    title: string,
    body: string,
    kind: PortalRequest["kind"],
  ): PortalRequest => ({
    id,
    accountId: info.accountId,
    clientName: "Jamie Morgan",
    policyId: info.policyId,
    kind,
    title,
    body,
    status: "open",
    ownerId: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
    messages: [
      { id, author: "Jamie Morgan", audience: "client", body, at: now },
    ],
  });
  await store.create(
    info.tenantId,
    "fixture",
    make(
      id,
      "Certificate for a new project",
      "Please provide a certificate for our upcoming project with Meadow Lane Properties.",
      "certificate",
    ),
  );
  await store.update(
    info.tenantId,
    owner.id,
    null,
    id,
    {
      id: "cf43c66b-82f5-4dde-b679-b348a4b8d901",
      version: 1,
      status: "waiting",
      ownerId: owner.id,
      body: "Happy to help. Please send the certificate holder’s full mailing address and the date you need it by.",
    },
    owner.name,
  );
  const second = "b8cc7b6a-4faa-488f-a7fb-4e7d8cb8da02";
  await store.create(
    info.tenantId,
    "fixture",
    make(
      second,
      "Update mailing address",
      "Our mailing address is changing. Please let us know which information you need.",
      "profile",
    ),
  );
  await store.update(
    info.tenantId,
    owner.id,
    null,
    second,
    {
      id: "cf43c66b-82f5-4dde-b679-b348a4b8d902",
      version: 1,
      status: "in_progress",
      ownerId: owner.id,
      body: "We’re reviewing the affected policies and will follow up here.",
    },
    owner.name,
  );
  const documents = await repository.list(info.tenantId, "documents", {
    accountId: info.accountId,
    limit: 200,
    includeArchived: "false",
  });
  for (const doc of documents.items
    .filter((d) => ["policy", "certificate"].includes(d.data.category))
    .slice(0, 3))
    await store.share(info.tenantId, "fixture", doc.id, true);
  await seedPortalDocuments(store, repository, files, info, members);
}

/**
 * A declarations page for each of the fictional client's policies, shared with them, so
 * their Documents page opens with real files. Safe to repeat: existing files are kept.
 */
async function seedPortalDocuments(
  store: PortalStore,
  repository: AmsRepository,
  files: AmsFiles,
  info: AmsDemoInfo,
  members: AmsMember[],
) {
  const { tenantId, accountId } = info;
  const filter = { accountId, limit: 200, includeArchived: "false" as const };
  const [account, policies, existing] = await Promise.all([
    repository.get(tenantId, "accounts", accountId),
    repository.list(tenantId, "policies", filter),
    repository.list(tenantId, "documents", filter),
  ]);
  if (!account) return;
  const service = new AmsService({ repository, members: async () => members });
  const actor = {
    tenantId,
    userId: members.find((m) => m.role === "admin")!.id,
    name: "Alex Morgan",
    role: "admin" as const,
  };
  const { address } = account.data;
  for (const policy of policies.items) {
    const p = policy.data;
    if (p.status === "draft") continue;
    const name = `${p.line} declarations ${p.number}.pdf`;
    if (existing.items.some((d) => d.data.name === name)) continue;
    const bytes = await renderDemoPdf(
      declarations({
        id: policy.id,
        accountName: account.data.name,
        address: [
          address.line1,
          [address.city, address.state, address.postalCode]
            .filter(Boolean)
            .join(" "),
        ]
          .filter(Boolean)
          .join(", "),
        line: p.line,
        number: p.number,
        carrier: p.carrier,
        effectiveDate: p.effectiveDate,
        expirationDate: p.expirationDate,
        premium: p.premiumCents / 100,
        coverages: p.coverages.map((c) => ({
          name: c.name,
          ...(c.limit ? { limit: c.limit } : {}),
          ...(c.deductible ? { deductible: c.deductible } : {}),
        })),
      }),
      new Date(policy.createdAt),
    );
    const digest = createHash("sha256")
      .update(`portal-declarations:${policy.id}`)
      .digest("hex");
    const commandId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
    const metadata = verifiedFile(name, bytes);
    const storageKey = `ams-documents/${tenantId}/${commandId}/${metadata.sha256}`;
    await files.put(storageKey, bytes, metadata.mediaType);
    const created = await service.createDocument(actor, {
      id: commandId,
      action: "create",
      kind: "documents",
      reason: "Fictional local portal fixture",
      data: {
        accountId,
        policyId: policy.id,
        ...metadata,
        bytes: bytes.length,
        storageKey,
        category: "policy",
        supersedesId: null,
        description: `Current-term declarations from ${p.carrier}.`,
      },
    });
    await store.share(tenantId, "fixture", created.records[0].id, true);
  }
}
