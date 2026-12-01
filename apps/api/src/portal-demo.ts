import { PortalStore } from "./portal-store.js";
import type { AmsDemoInfo } from "./local-demo.js";
import { AmsService } from "./service.js";
import {
  amsCalendarDate,
  type AmsMember,
  type AmsRecord,
  type PortalBrand,
  type PortalRequest,
} from "@openams/contracts";
import { createHash } from "node:crypto";
import { declarations } from "./demo-documents.js";
import { renderDemoPdf } from "./demo-files.js";
import { fileHash, verifiedFile, type AmsFiles } from "./files.js";
import { processCertificatePdf } from "./certificate-renderer.js";
import { certificateShare, idCardShare } from "./portal-self-service.js";
import { digest, type AmsRepository } from "./repository.js";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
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
    await seedPortalSelfService(store, repository, files, info, members);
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

const fixtureId = (key: string) => {
  const hex = createHash("sha256")
    .update(`portal-fixture:${key}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const SAMPLE_FORM = "Certificate of insurance (sample form)";
const SAMPLE_HOLDER = "Riverbend Commons LLC";

/** A plain fillable form of the agency's own, so the evaluation needs no licensed form. */
async function sampleCertificateForm() {
  const pdf = await PDFDocument.create();
  const at = new Date("2026-01-01T00:00:00Z");
  pdf.setTitle(SAMPLE_FORM);
  pdf.setCreationDate(at);
  pdf.setModificationDate(at);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  const muted = rgb(0.36, 0.38, 0.44);
  page.drawText("CERTIFICATE OF INSURANCE", {
    x: 40,
    y: 736,
    size: 17,
    font: bold,
  });
  page.drawText(
    "Sample form for a local evaluation. The agency, insured, holder and policies are fictional.",
    { x: 40, y: 718, size: 8.5, font: regular, color: muted },
  );
  const form = pdf.getForm();
  const field = (
    key: string,
    label: string,
    box: { x: number; y: number; width: number; height: number },
    lines = 1,
  ) => {
    page.drawText(label, {
      x: box.x,
      y: box.y + box.height + 5,
      size: 7.5,
      font: bold,
      color: muted,
    });
    const input = form.createTextField(key);
    if (lines > 1) input.enableMultiline();
    input.setMaxLength(lines > 1 ? 1200 : 60);
    input.addToPage(page, { ...box, borderWidth: 0.6 });
  };
  field("date", "DATE", { x: 452, y: 728, width: 120, height: 20 });
  field("agency", "AGENCY", { x: 40, y: 622, width: 258, height: 64 }, 4);
  field("insured", "INSURED", { x: 314, y: 622, width: 258, height: 64 }, 4);
  field(
    "policies",
    "POLICIES IN FORCE",
    { x: 40, y: 430, width: 532, height: 164 },
    10,
  );
  field(
    "description",
    "DESCRIPTION OF OPERATIONS, LOCATIONS AND VEHICLES",
    { x: 40, y: 318, width: 532, height: 84 },
    5,
  );
  field(
    "holder",
    "CERTIFICATE HOLDER",
    { x: 40, y: 208, width: 300, height: 82 },
    5,
  );
  for (const [index, line] of [
    "Issued for information only. This certificate does not change the coverage",
    "provided by the policies listed, which is governed by their own terms.",
  ].entries())
    page.drawText(line, {
      x: 40,
      y: 176 - index * 12,
      size: 8.5,
      font: regular,
      color: muted,
    });
  return Buffer.from(await pdf.save());
}

/**
 * What the fictional client can get on their own: a reviewed certificate they may issue
 * to new holders. Runs through the same template, preparation and issuance steps staff
 * use. Safe to repeat: an existing template or certificate is kept.
 */
async function seedPortalSelfService(
  store: PortalStore,
  repository: AmsRepository,
  files: AmsFiles,
  info: AmsDemoInfo,
  members: AmsMember[],
) {
  const { tenantId, accountId } = info;
  const filter = { accountId, limit: 200, includeArchived: "false" as const };
  const [account, policies, certificates, templates, setup] = await Promise.all(
    [
      repository.get(tenantId, "accounts", accountId),
      repository.list(tenantId, "policies", filter),
      repository.list(tenantId, "certificates", filter),
      repository.list(tenantId, "certificatetemplates", {
        limit: 200,
        includeArchived: "false",
      }),
      repository.get(tenantId, "workspace", "agency"),
    ],
  );
  const timeZone = setup?.data.timeZone || "America/New_York";
  const today = amsCalendarDate(new Date(), timeZone);
  const active = policies.items.filter((p) => p.data.status === "active");
  if (
    !account ||
    !active.length ||
    certificates.items.some((c) => c.data.holderName === SAMPLE_HOLDER)
  )
    return;
  const service = new AmsService({
    repository,
    members: async () => members,
    timeZone: async () => timeZone,
  });
  const actor = {
    tenantId,
    userId: members.find((m) => m.role === "admin")!.id,
    name: "Alex Morgan",
    role: "admin" as const,
  };
  const reason = "Fictional local portal fixture";
  let template = templates.items.find(
    (t) => t.data.name === SAMPLE_FORM && !t.data.revokedAt,
  );
  if (!template) {
    const bytes = await sampleCertificateForm();
    const sha256 = fileHash(bytes);
    const id = fixtureId(`template:${tenantId}`);
    const storageKey = `ams-documents/${tenantId}/templates/${id}/${sha256}`;
    await files.put(storageKey, bytes, "application/pdf");
    const registered = await service.registerCertificateTemplate(actor, {
      id,
      action: "create",
      kind: "certificatetemplates",
      reason,
      data: {
        name: SAMPLE_FORM,
        edition: "Evaluation 2026",
        authorization: "The agency's own sample form; fictional fixture",
        authorizedBy: actor.userId,
        authorizedAt: new Date().toISOString(),
        storageKey,
        sha256,
        bytes: bytes.length,
        fields: (await processCertificatePdf(bytes)).fields,
        requestFingerprint: digest({ operation: "template", id, sha256 }),
      },
    });
    template = registered.records[0] as AmsRecord<"certificatetemplates">;
  }
  const us = (date: string) =>
    `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}`;
  const { address } = account.data;
  const created = await service.execute(actor, {
    id: fixtureId(`certificate:${tenantId}`),
    kind: "certificates",
    action: "create",
    reason,
    data: {
      accountId,
      holderName: SAMPLE_HOLDER,
      holderAddress: {
        line1: "400 Example Plaza",
        city: "Albany",
        state: "NY",
        postalCode: "12207",
      },
      description: "Evidence of coverage for work at the insured's job sites.",
      policyIds: active.map((p) => p.id),
      requestedDate: today,
    },
  });
  let certificate = created.records[0];
  const fields = {
    date: us(today),
    agency: [
      (setup?.data.name || "Harbor Agency").replace(/\s*·\s*Demo$/, ""),
      "White Plains, NY",
      "555-0100",
    ].join("\n"),
    insured: [
      account.data.legalName || account.data.name,
      address.line1,
      [address.city, address.state, address.postalCode]
        .filter(Boolean)
        .join(" "),
    ]
      .filter(Boolean)
      .join("\n"),
    policies: active
      .map((p) =>
        [
          `${p.data.line} - ${p.data.carrier} - ${p.data.number}`,
          `   ${us(p.data.effectiveDate)} to ${us(p.data.expirationDate)}: ${p.data.coverages
            .map((c) => [c.name, c.limit].filter(Boolean).join(" "))
            .join("; ")}`,
        ].join("\n"),
      )
      .join("\n"),
    description:
      "Operations of the named insured at its job sites in New York State.",
    holder: [SAMPLE_HOLDER, "400 Example Plaza", "Albany, NY 12207"].join("\n"),
  };
  const bytes = Buffer.from(
    (
      await processCertificatePdf(
        await files.get(template!.data.storageKey),
        fields,
      )
    ).bytes!,
  );
  const sha256 = fileHash(bytes);
  const documentId = fixtureId(`certificate-pdf:${tenantId}`);
  const storageKey = `ams-documents/${tenantId}/${documentId}/${sha256}`;
  await files.put(storageKey, bytes, "application/pdf");
  const filed = await service.createDocument(actor, {
    id: documentId,
    action: "create",
    kind: "documents",
    reason,
    data: {
      accountId,
      name: `Certificate - ${SAMPLE_HOLDER}.pdf`,
      mediaType: "application/pdf",
      bytes: bytes.length,
      sha256,
      storageKey,
      category: "certificate",
      description: `Generated from ${SAMPLE_FORM} (Evaluation 2026).`,
    },
  });
  const document = filed.records.find((r) => r.kind === "documents")!;
  const prepared = await service.prepareCertificate(actor, {
    id: fixtureId(`certificate-prepare:${tenantId}`),
    kind: "certificates",
    action: "certificate.prepare",
    recordId: certificate.id,
    expectedVersion: certificate.version,
    reason,
    data: {
      documentId: document.id,
      preparation: {
        formId: SAMPLE_FORM,
        templateId: template!.id,
        templateSha256: template!.data.sha256,
        accountVersion: account.version,
        policyVersions: active.map((p) => ({ id: p.id, version: p.version })),
        fields,
      },
    },
  });
  certificate = prepared.records.find((r) => r.kind === "certificates")!;
  await service.execute(actor, {
    id: fixtureId(`certificate-issue:${tenantId}`),
    kind: "certificates",
    action: "certificate.issue",
    recordId: certificate.id,
    expectedVersion: certificate.version,
    reason,
    data: { documentId: document.id, reviewed: true },
  });
  await store.share(tenantId, "fixture", document.id, true, accountId);
  await store.share(
    tenantId,
    "fixture",
    certificateShare(certificate.id),
    true,
    accountId,
  );
}
