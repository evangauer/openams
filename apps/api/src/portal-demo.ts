import { PortalStore } from "./portal-store.js";
import { demoOffice, type AmsDemoInfo } from "./local-demo.js";
import { AmsService } from "./service.js";
import { calendarDays } from "./task-follow-up.js";
import {
  amsCalendarDate,
  amsPolicyStatusAt,
  certificateOrder,
  certificateValues,
  fieldText,
  type AmsData,
  type AmsMember,
  type AmsRecord,
  type PortalBrand,
  type PortalRequest,
} from "@openams/contracts";
import { createHash } from "node:crypto";
import { declarations } from "./demo-documents.js";
import { renderDemoPdf } from "./demo-files.js";
import { fileHash, verifiedFile, type AmsFiles } from "./files.js";
import { standardCertificate } from "./certificate-form.js";
import { processCertificatePdf } from "./certificate-renderer.js";
import { certificateFileName } from "./certificate-routes.js";
import { certificateShare, idCardShare } from "./portal-self-service.js";
import { digest, type AmsRepository } from "./repository.js";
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

/** Who the fictional records come from. */
const fixtureActor = (tenantId: string, members: AmsMember[]) => ({
  tenantId,
  userId: members.find((m) => m.role === "admin")!.id,
  name: "Alex Morgan",
  role: "admin" as const,
});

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
    await seedComingCancellation(repository, info, members);
    await seedPortalDocuments(store, repository, files, info, members);
    await seedPortalSelfService(store, repository, files, info, members);
    return;
  }
  const now = new Date().toISOString();
  const owner = members.find((m) => m.role === "manager")!;
  const actor = fixtureActor(info.tenantId, members);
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
      // The auto policy lists its vehicles, so the client can get ID cards for them.
      const exposureIds: string[] = [];
      if (p.line === "Commercial auto")
        for (const [index, vehicle] of [
          {
            year: 2023,
            make: "Ford",
            model: "F-250",
            vin: "DEMO1FT7W2BT0PEC0001",
          },
          {
            year: 2024,
            make: "Ram",
            model: "ProMaster 2500",
            vin: "DEMO3C6LRVDG2RE00002",
          },
        ].entries()) {
          const added = await service.execute(actor, {
            id: commandId.replace("470b", `47a${index}`),
            kind: "exposures",
            action: "create",
            reason: "Fictional local portal fixture",
            data: {
              accountId: info.accountId,
              kind: "vehicle",
              name: `${vehicle.year} ${vehicle.make} ${vehicle.model}`,
              values: { ...vehicle, use: "Service" },
            },
          });
          exposureIds.push(added.records[0].id);
        }
      const created = await service.execute(actor, {
        id: commandId,
        kind: "policies",
        action: "create",
        reason: "Fictional local portal fixture",
        data: {
          ...data,
          exposureIds,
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
      if (exposureIds.length)
        await store.share(
          info.tenantId,
          "fixture",
          idCardShare(draft.id),
          true,
          info.accountId,
        );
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
  await seedComingCancellation(repository, info, members);
  await seedPortalDocuments(store, repository, files, info, members);
  await seedPortalSelfService(store, repository, files, info, members);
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
  const actor = fixtureActor(tenantId, members);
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

const fixtureId = (key: string) => {
  const hex = createHash("sha256")
    .update(`portal-fixture:${key}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
/** Who the fictional client gave a certificate to. Copies are offered from the first. */
const SAMPLE_HOLDERS = [
  {
    holderName: "Riverbend Commons LLC",
    holderAddress: {
      line1: "400 Example Plaza",
      city: "Albany",
      state: "NY",
      postalCode: "12207",
    },
    description:
      "Operations of the named insured at its job sites in New York State.",
  },
  {
    holderName: "Cedar Point Property Group LLC",
    holderAddress: {
      line1: "18 Sample Street",
      line2: "Suite 200",
      city: "Yonkers",
      state: "NY",
      postalCode: "10701",
    },
    description: "Interior renovation at 18 Sample Street, Yonkers, NY.",
  },
];

/** Nothing is added to a sample client someone has since archived or merged. */
const openAccount = (
  account: AmsRecord<"accounts"> | null,
): account is AmsRecord<"accounts"> =>
  Boolean(account && !account.archivedAt && !account.data.consolidation);

/**
 * A policy with a cancellation coming, so the agency can try showing the client the
 * notice, or not. Safe to repeat: an existing policy is kept.
 */
async function seedComingCancellation(
  repository: AmsRepository,
  { tenantId, accountId }: AmsDemoInfo,
  members: AmsMember[],
) {
  const number = "DEMO-IM-4417";
  const [account, { items }] = await Promise.all([
    repository.get(tenantId, "accounts", accountId),
    repository.list(tenantId, "policies", {
      accountId,
      limit: 200,
      includeArchived: "true",
    }),
  ]);
  if (!openAccount(account) || items.some(({ data }) => data.number === number))
    return;
  const service = new AmsService({ repository, members: async () => members });
  const actor = fixtureActor(tenantId, members);
  const reason = "Fictional local portal fixture";
  const today = new Date().toISOString().slice(0, 10);
  const { records } = await service.execute(actor, {
    id: fixtureId(`equipment:${tenantId}`),
    kind: "policies",
    action: "create",
    reason,
    data: {
      accountId,
      number,
      line: "Inland marine",
      carrier: "Lakeshore Mutual",
      effectiveDate: calendarDays(today, -200),
      expirationDate: calendarDays(today, 165),
      premiumCents: 96000,
      coverages: [
        {
          name: "Contractors equipment",
          limit: "$85,000",
          deductible: "$1,000",
        },
      ],
    },
  });
  let policy = records[0];
  for (const [action, data, why] of [
    ["policy.issue", {}, reason],
    [
      "policy.cancel",
      { effectiveDate: calendarDays(today, 30) },
      "Nonpayment of premium (fictional)",
    ],
  ] as const)
    policy = (
      await service.execute(actor, {
        id: fixtureId(`equipment-${action}:${tenantId}`),
        kind: "policies",
        action,
        recordId: policy.id,
        expectedVersion: policy.version,
        reason: why,
        data: { ...data, sourceReference: reason },
      })
    ).records.find(({ kind }) => kind === "policies")!;
}

/**
 * The certificates the fictional client was given, and one they may issue to new holders
 * on their own. Runs through the same form, preparation and issuance steps staff use.
 * Safe to repeat: an existing form or certificate is kept.
 */
async function seedPortalSelfService(
  store: PortalStore,
  repository: AmsRepository,
  files: AmsFiles,
  info: AmsDemoInfo,
  members: AmsMember[],
) {
  const { tenantId, accountId } = info;
  const filter = { accountId, limit: 200, includeArchived: "true" as const };
  const [account, policies, certificates, exposures, templates, workspace] =
    await Promise.all([
      repository.get(tenantId, "accounts", accountId),
      repository.list(tenantId, "policies", filter),
      repository.list(tenantId, "certificates", filter),
      repository.list(tenantId, "exposures", filter),
      repository.list(tenantId, "certificatetemplates", {
        limit: 200,
        includeArchived: "false",
      }),
      repository.get(tenantId, "workspace", "agency"),
    ]);
  const timeZone = workspace?.data.timeZone || "America/New_York";
  const today = amsCalendarDate(new Date(), timeZone);
  const active = certificateOrder(
    policies.items
      // In force today, and not about to be cancelled.
      .filter(
        ({ data, archivedAt }) =>
          !archivedAt &&
          data.status === "active" &&
          amsPolicyStatusAt(data, today) === "active",
      )
      .map((record) => ({ line: record.data.line, record })),
  ).map(({ record }) => record);
  const missing = SAMPLE_HOLDERS.filter(
    ({ holderName }) =>
      !certificates.items.some(({ data }) => data.holderName === holderName),
  );
  if (!openAccount(account) || !active.length || !missing.length) return;
  const service = new AmsService({
    repository,
    members: async () => members,
    timeZone: async () => timeZone,
  });
  const actor = fixtureActor(tenantId, members);
  const reason = "Fictional local portal fixture";
  let office = workspace?.data;
  if (workspace && !workspace.data.address?.line1) {
    const configured = await service.execute(actor, {
      id: fixtureId(`office:${tenantId}`),
      kind: "workspace",
      action: "workspace.configure",
      recordId: workspace.id,
      expectedVersion: workspace.version,
      reason,
      data: {
        ...workspace.data,
        address: demoOffice,
        calendarAcknowledged: true,
      },
    });
    office = configured.records[0].data as AmsData<"workspace">;
  }

  const { bytes: blank, ...form } = await standardCertificate();
  let template = templates.items.find(
    ({ data }) => !data.revokedAt && data.sha256 === fileHash(blank),
  );
  if (!template) {
    const sha256 = fileHash(blank);
    const id = fixtureId(`standard-form:${tenantId}:${sha256}`);
    const storageKey = `ams-documents/${tenantId}/templates/${id}/${sha256}`;
    await files.put(storageKey, blank, "application/pdf");
    const registered = await service.registerPdfTemplate(actor, {
      id,
      action: "create",
      kind: "certificatetemplates",
      reason,
      data: {
        ...form,
        authorizedBy: actor.userId,
        authorizedAt: new Date().toISOString(),
        storageKey,
        sha256,
        bytes: blank.length,
        requestFingerprint: digest({ operation: "template", id, sha256 }),
      },
    });
    template = registered.records[0] as AmsRecord<"certificatetemplates">;
  }

  for (const holder of missing) {
    const step = (name: string) =>
      fixtureId(`${name}:${tenantId}:${holder.holderName}`);
    const created = await service.execute(actor, {
      id: step("certificate"),
      kind: "certificates",
      action: "create",
      reason,
      data: {
        accountId,
        ...holder,
        policyIds: active.map(({ id }) => id),
        requestedDate: today,
      },
    });
    const requested = created.records[0] as AmsRecord<"certificates">;
    const { values } = certificateValues({
      certificate: requested.data,
      account: account.data,
      workspace: office,
      agency: "Harbor Agency",
      policies: active.map(({ data }) => data),
      items: exposures.items,
      date: today,
    });
    const fields: Record<string, string> = {
      "Authorized representative": actor.name,
    };
    form.fields.forEach(({ pdfKey, multiline }, index) => {
      const value = values[form.mapping[index]];
      if (value) fields[pdfKey] = fieldText(value, multiline);
    });
    const pdf = Buffer.from((await processCertificatePdf(blank, fields)).bytes!);
    const sha256 = fileHash(pdf);
    const documentId = step("certificate-pdf");
    const storageKey = `ams-documents/${tenantId}/${documentId}/${sha256}`;
    await files.put(storageKey, pdf, "application/pdf");
    const filed = await service.createDocument(actor, {
      id: documentId,
      action: "create",
      kind: "documents",
      reason,
      data: {
        accountId,
        name: certificateFileName(holder.holderName),
        mediaType: "application/pdf",
        bytes: pdf.length,
        sha256,
        storageKey,
        category: "certificate",
        description: `Generated from ${form.name} (${form.edition}).`,
      },
    });
    const document = filed.records.find((r) => r.kind === "documents")!;
    const prepared = await service.prepareCertificate(actor, {
      id: step("certificate-prepare"),
      kind: "certificates",
      action: "certificate.prepare",
      recordId: requested.id,
      expectedVersion: requested.version,
      reason,
      data: {
        documentId: document.id,
        preparation: {
          formId: form.name,
          templateId: template.id,
          templateSha256: template.data.sha256,
          accountVersion: account.version,
          policyVersions: active.map(({ id, version }) => ({ id, version })),
          fields,
        },
      },
    });
    const certificate = prepared.records.find((r) => r.kind === "certificates")!;
    await service.execute(actor, {
      id: step("certificate-issue"),
      kind: "certificates",
      action: "certificate.issue",
      recordId: certificate.id,
      expectedVersion: certificate.version,
      reason,
      data: { documentId: document.id, reviewed: true },
    });
    await store.share(tenantId, "fixture", document.id, true, accountId);
    if (holder === SAMPLE_HOLDERS[0])
      await store.share(
        tenantId,
        "fixture",
        certificateShare(certificate.id),
        true,
        accountId,
      );
  }
}
