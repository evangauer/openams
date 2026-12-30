import {
  applicationRows,
  applicationTitle,
  applicationValues,
  type AmsRecord,
  type ApplicationDraft,
  type FormContents,
} from "@openams/contracts";
import { AmsError, digest } from "./repository.js";
import { processCertificatePdf } from "./certificate-renderer.js";
import { fileHash, type AmsFiles } from "./files.js";

type Template = AmsRecord<"applicationtemplates">;
type Deal = AmsRecord<"opportunities">;
type Source = { templateId: string; templateVersion: string };

export async function applicationBytes(
  files: AmsFiles,
  tenant: string,
  template: AmsRecord<"applicationtemplates">,
) {
  const t = template.data;
  if (
    template.archivedAt ||
    t.revokedAt ||
    !t.storageKey.startsWith(`ams-documents/${tenant}/applications/`)
  )
    throw new AmsError(
      409,
      "template_unavailable",
      "Choose an active application edition.",
    );
  const bytes = await files.get(t.storageKey);
  if (bytes.length !== t.bytes || fileHash(bytes) !== t.sha256)
    throw new AmsError(
      409,
      "template_integrity",
      "The stored form no longer matches the original PDF.",
    );
  return bytes;
}

export function activeApplication(
  template: Template | null,
  source: Source,
): asserts template is Template {
  if (
    !template ||
    template.id !== source.templateId ||
    template.version !== source.templateVersion ||
    template.archivedAt ||
    template.data.revokedAt ||
    !template.data.approval
  )
    throw new AmsError(
      409,
      "application_inactive",
      "Use a current, approved form edition.",
    );
}

export function validateOverrides(template: Template, draft: ApplicationDraft) {
  activeApplication(template, draft);
  for (const [key, value] of Object.entries(draft.overrides)) {
    const i = Number(key);
    const f = template.data.fields[i];
    if (
      !f ||
      template.data.approval!.mapping[i].source === "skip" ||
      Boolean(f.checkbox) !== (typeof value === "boolean") ||
      (typeof value === "string" &&
        (value.length > (f.limit || 4000) ||
          (!f.multiline && /[\r\n]/.test(value))))
    )
      throw new AmsError(
        422,
        "invalid_override",
        "Correct the entries for this edition before saving.",
      );
  }
}

export function formSources(
  deal: Deal,
  account: AmsRecord<"accounts">,
  workspace: AmsRecord<"workspace"> | null,
  agency: string,
  on: FormContents,
) {
  const read = (contents?: FormContents) =>
    applicationValues(
      account.data,
      workspace?.data,
      agency,
      deal.data,
      contents,
    );
  const values = read(on);
  const base = read();
  // Other forms, checklist updates and market responses are independent of
  // this edition. A changed applicant, request or override requires new review.
  return function (source: Source, template: Template) {
    // So do the vehicles, people and limits this edition's mapping prints.
    const printed = { ...base };
    for (const map of template.data.approval?.mapping ?? [])
      printed[map.source] = values[map.source] ?? "";
    const draft = deal.data.applicationDrafts?.find(
      (d) => d.templateId === source.templateId,
    );
    const overrides = draft?.overrides || {};
    return {
      values,
      overrides,
      sourceHash: digest({
        id: deal.id,
        account: account.version,
        workspace: workspace?.version || null,
        values: printed,
        overrides,
        year: deal.data.targetYear,
        template: source.templateVersion,
      }),
    };
  };
}

export async function renderApplication(
  files: AmsFiles,
  tenant: string,
  template: Template,
  inputs: ReturnType<ReturnType<typeof formSources>>,
) {
  const rows = applicationRows(template.data, inputs.values, inputs.overrides);
  const problem = rows.find((row) => row.problem || row.missing);
  if (problem)
    throw new AmsError(
      422,
      "application_incomplete",
      `Page ${problem.field.page}, ${problem.label}. ${problem.problem || "A required answer is missing."}`,
    );
  if (!rows.some((r) => r.filled))
    throw new AmsError(
      422,
      "application_empty",
      "Enter at least one answer before reviewing.",
    );
  const original = await applicationBytes(files, tenant, template);
  const fields = Object.fromEntries(rows.map((r) => [r.field.key, r.value]));
  const rendered = await processCertificatePdf(original, fields, "application");
  if (!rendered.bytes || rendered.bytes.length > 10 * 1024 * 1024)
    throw new AmsError(
      413,
      "application_size",
      "Use a smaller application template.",
    );
  return {
    pdf: Buffer.from(rendered.bytes),
    title: applicationTitle(template.data),
    origin: {
      templateId: template.id,
      templateVersion: template.version,
      sourceHash: inputs.sourceHash,
    },
  };
}
