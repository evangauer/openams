import {
  amsSubmissionAnswers,
  outstandingRequirements,
  type AmsRecord,
  type AmsSubmissionPreview,
  type AmsSubmissionReview,
} from "@openams/contracts";
import {
  AmsError,
  accountScope,
  digest,
  type AmsRepository,
} from "./repository.js";

type Document = AmsRecord<"documents">;
function invalid(message: string): never {
  throw new AmsError(422, "submission_incomplete", message);
}
function distinct(ids: string[]) {
  if (new Set(ids).size !== ids.length) invalid("Select each item only once.");
}
export const MAX_PACKET_BYTES = 20 * 1024 * 1024;
function attachmentName(file: Document, index: number) {
  // Use numbered, flat, portable paths even when the source came from a form.
  const name = file.data.name
    .normalize("NFC")
    .replace(/[^a-zA-Z0-9 ._-]/g, "_")
    .trim();
  const dot = name.lastIndexOf(".");
  const ext = dot < 1 ? "" : name.slice(dot + 1).toLowerCase();
  if (
    !["pdf", "jpg", "jpeg", "png", "docx", "xlsx", "txt", "csv"].includes(ext)
  )
    invalid(
      "Select PDF, image, text, CSV or Office documents. Email originals stay in the account.",
    );
  return `${String(index + 1).padStart(2, "0")}-${name.slice(0, dot).slice(0, 120)}.${ext}`;
}

/** The review and renderer use the same explicit fields. No raw account,
 * opportunity or intake reaches the PDF. */
export async function reviewSubmission(
  repository: AmsRepository,
  tenant: string,
  id: string,
  input: AmsSubmissionReview,
  fallbackName: () => Promise<string>,
) {
  const { selection } = input;
  const get = <K extends AmsRecord["kind"]>(kind: K, recordId: string) =>
    repository.get(tenant, kind, recordId);
  const [deal, workspace] = await Promise.all([
    get("opportunities", id),
    get("workspace", "agency"),
  ]);
  if (!deal || deal.archivedAt)
    throw new AmsError(404, "not_found", "Opportunity not found.");
  if (deal.version !== input.expectedVersion || deal.data.closedAt)
    throw new AmsError(
      409,
      "stale_record",
      "Open the current opportunity before preparing documents.",
    );
  const d = deal.data;
  const scope = await accountScope(repository, tenant, d.accountId);
  const account = await get("accounts", scope[0]);
  if (!account || account.archivedAt || account.data.consolidation)
    throw new AmsError(
      409,
      "account_unavailable",
      "Review the active account before preparing documents.",
    );
  const a = account.data;
  const preview: AmsSubmissionPreview = {
    type: selection.type,
    agency: workspace?.data.name || (await fallbackName()),
    contact: [workspace?.data.email, workspace?.data.phone]
      .filter(Boolean)
      .join("  /  "),
    applicant: a.legalName || a.name,
    line: d.line,
    year: d.targetYear,
    market: "",
    sections: [],
    attachments: [],
    options: [],
    currentPremiumCents: null,
    notice:
      selection.type === "application"
        ? "For underwriting review. This summary does not replace a signed carrier application or request binding."
        : "For discussion only. Compare limits, deductibles and exclusions before choosing an option. Coverage requires separate confirmation.",
  };
  const files: Document[] = [];
  const prep = d.preparation;
  if (selection.type === "application") {
    if (!d.requestedCoverage || !prep?.effectiveDate)
      invalid("Enter the requested coverage and effective date.");
    if (
      d.missingInfo ||
      outstandingRequirements(prep, selection.marketId).length
    )
      invalid(
        "Resolve missing information and outstanding requirements for this packet.",
      );
    if (selection.marketId) {
      const market = d.markets.find((m) => m.id === selection.marketId);
      if (!market || ["withdrawn", "declined"].includes(market.status))
        invalid("Select an available market on this opportunity.");
      preview.market = market.carrier;
    }
    const address = [
      a.address.line1,
      a.address.line2,
      a.address.city,
      [a.address.state, a.address.postalCode].filter(Boolean).join(" "),
    ].filter(Boolean);
    if (address.length && a.address.country) address.push(a.address.country);
    const profile = [
      { label: "Trading name", value: a.dba },
      { label: "Mailing address", value: address.join(", ") },
      { label: "Industry", value: a.industry },
      { label: "Operations", value: prep.operations },
    ].filter((f) => f.value);
    if (profile.length)
      preview.sections.push({ heading: "Applicant details", fields: profile });
    preview.sections.push({
      heading: "Coverage request",
      fields: [
        { label: "Requested effective date", value: prep.effectiveDate },
        { label: "Coverage and limits", value: d.requestedCoverage },
      ],
    });
    if (prep.answerKeys.length) {
      const intake = d.formSubmissionId
        ? await get("formsubmissions", d.formSubmissionId)
        : null;
      if (
        !intake ||
        intake.archivedAt ||
        intake.data.status !== "filed" ||
        !scope.includes(intake.data.accountId || "")
      )
        invalid("Review the original filed application on this account.");
      const answers = new Map(
        amsSubmissionAnswers(intake.data).map((item) => [item.key, item]),
      );
      const fields = prep.answerKeys.map((key) => {
        const answer = answers.get(key);
        if (!answer) invalid("An intake answer is no longer available.");
        return { label: answer.label, value: answer.value };
      });
      preview.sections.push({ heading: "Application responses", fields });
    }
    distinct(selection.documentIds);
    if (selection.documentIds.some((id) => !d.documentIds.includes(id)))
      invalid("Choose documents linked to this opportunity.");
    const documents = await Promise.all(
      selection.documentIds.map((id) => get("documents", id)),
    );
    for (const file of documents) {
      if (
        !file ||
        file.archivedAt ||
        file.data.submissionOutput ||
        !scope.includes(file.data.accountId) ||
        !file.data.storageKey.startsWith(`ams-documents/${tenant}/`)
      )
        invalid("Choose original documents from this account.");
      preview.attachments.push({
        name: attachmentName(file, files.length),
        bytes: file.data.bytes,
      });
      files.push(file);
    }
    if (files.reduce((total, f) => total + f.data.bytes, 0) >= MAX_PACKET_BYTES)
      throw new AmsError(
        413,
        "packet_size",
        "Keep the complete packet under 20 MB.",
      );
  } else {
    distinct(selection.options.map((o) => o.marketId));
    preview.currentPremiumCents = selection.includeCurrentPremium
      ? d.currentPremiumCents
      : null;
    preview.options = selection.options.map((option) => {
      const market = d.markets.find((m) => m.id === option.marketId);
      if (!market || market.status !== "quoted" || market.premiumCents === null)
        invalid(
          "Only current quotes with a premium can appear in the comparison.",
        );
      return {
        // The carrier heading is one line of input, even for pasted names.
        carrier: market.carrier.replace(/\s+/g, " "),
        premiumCents: market.premiumCents,
        terms: option.terms,
      };
    });
  }
  if (Buffer.byteLength(JSON.stringify(preview)) > 90000)
    throw new AmsError(
      413,
      "too_long",
      "Shorten the selected responses or terms before preparing the document.",
    );
  const accountVersion = account.version;
  const workspaceVersion = workspace?.version ?? null;
  const reviewHash = digest({
    tenant,
    id,
    input,
    accountVersion,
    workspaceVersion,
    preview,
    attachments: files.map((f) => f.version),
  });
  return {
    preview,
    reviewHash,
    files,
    deal,
    accountVersion,
    workspaceVersion,
    accountId: account.id,
  };
}
