import { checkReviewedSource } from "./renewal-marketing.js";
import { selectionPrice } from "./binding.js";
import { HEIC, jpegName } from "./heic.js";
import {
  activeApplication,
  formSources,
  renderApplication,
} from "./application-preparation.js";
import { fileHash, type AmsFiles } from "./files.js";
import {
  amsSubmissionAnswers,
  AMS_INTEREST_TYPES,
  applicationTitle,
  formDate,
  interestLine,
  itemDetails,
  itemName,
  MATCHING_COVERAGE,
  monthsLong,
  outstandingRequirements,
  priceBasis,
  requestedContents,
  termLength,
  withoutItems,
  type AmsItemKind,
  type AmsRecord,
  type AmsSubmissionPreview,
  type AmsSubmissionReview,
  type RenewalPrice,
} from "@openams/contracts";
import {
  AmsError,
  accountScope,
  digest,
  type AmsRepository,
} from "./repository.js";

type Document = AmsRecord<"documents">;
export type StaySource = RenewalPrice["source"] & { accountEpoch: number };
function invalid(message: string): never {
  throw new AmsError(422, "submission_incomplete", message);
}
function distinct(ids: string[]) {
  if (new Set(ids).size !== ids.length) invalid("Select each item only once.");
}
export const MAX_PACKET_BYTES = 20 * 1024 * 1024;
/** Each takes seconds to turn into a JPEG, and the request has a minute. */
const MAX_PHOTOS = 8;
function attachmentName(file: Document, index: number) {
  // Use numbered, flat, portable paths even when the source came from a form.
  const name = (
    file.data.mediaType === HEIC ? jpegName(file.data.name) : file.data.name
  )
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

const ITEM_HEADINGS: Record<AmsItemKind, string> = {
  vehicle: "Vehicles",
  driver: "Drivers",
  building: "Buildings",
  location: "Locations",
  equipment: "Equipment",
  payroll: "Payroll",
  operations: "Operations",
};
/** What the request lists: every coverage, item and interest, one field each. */
function contentSections(
  contents: ReturnType<typeof requestedContents>,
  items: AmsRecord<"exposures">[],
) {
  const sections = [
    {
      heading: "Coverages",
      fields: contents.coverages.map((coverage) => ({
        label: coverage.name,
        value:
          [
            coverage.limit,
            coverage.deductible && `Deductible ${coverage.deductible}`,
            coverage.exposureIds &&
              `For ${items
                .filter((item) => coverage.exposureIds!.includes(item.id))
                .map(itemName)
                .join("; ")}`,
            coverage.notes,
          ]
            .filter(Boolean)
            .join("\n") || "Requested",
      })),
    },
    ...Object.entries(ITEM_HEADINGS).map(([kind, heading]) => ({
      heading,
      fields: items
        .filter((item) => item.data.kind === kind)
        .map((item) => ({
          label: itemName(item),
          value: itemDetails(item) || "No further details recorded",
        })),
    })),
    {
      heading: "Others with an interest",
      fields: contents.interests.map((interest) => ({
        label: AMS_INTEREST_TYPES[interest.type],
        value: interestLine(interest, items),
      })),
    },
  ];
  return sections.filter(({ fields }) => fields.length);
}

/** The review and renderer use the same explicit fields. No raw account,
 * opportunity or intake reaches the PDF. */
export async function reviewSubmission(
  repository: AmsRepository,
  storage: AmsFiles,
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
  const expiring = d.renewal ? await get("policies", d.renewal.policyId) : null;
  if (d.renewal && selection.type !== "form") checkReviewedSource(d, expiring);
  const requested = requestedContents(d, expiring?.data);
  const items = (
    await Promise.all(requested.exposureIds.map((id) => get("exposures", id)))
  ).flatMap((item) => (item && !item.archivedAt ? [item] : []));
  const kept = new Set(items.map((item) => item.id));
  const contents = withoutItems(
    requested,
    new Set(requested.exposureIds.filter((id) => !kept.has(id))),
  );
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
    currentCovers: "",
    notice:
      selection.type === "application"
        ? "For underwriting review. This summary does not replace a signed carrier application or request binding."
        : "For discussion only. Compare limits, deductibles and exclusions before choosing an option. Coverage requires separate confirmation.",
  };
  const files: Document[] = [];
  let staySource: StaySource | undefined;
  let linkedQuote;
  const prep = d.preparation;
  const sources = formSources(deal, account, workspace, preview.agency, {
    contents,
    items,
  });
  let form: Awaited<ReturnType<typeof renderApplication>> | undefined;
  if (selection.type === "form") {
    const template = await get("applicationtemplates", selection.templateId);
    activeApplication(template, selection);
    form = await renderApplication(
      storage,
      tenant,
      template,
      sources(selection, template),
    );
    preview.formTitle = form.title;
    preview.notice =
      "Check the actual PDF against the printed form. This copy is unsigned and has not been sent.";
  } else if (selection.type === "application") {
    if (
      !(d.requestedCoverage || contents.coverages.length) ||
      !prep?.effectiveDate
    )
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
        {
          label: "Requested effective date",
          value: formDate(prep.effectiveDate),
        },
        { label: "Coverage and limits", value: d.requestedCoverage },
      ].filter((f) => f.value),
    });
    preview.sections.push(...contentSections(contents, items));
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

    const documents = await Promise.all(
      selection.documentIds.map((id) => get("documents", id)),
    );
    const editions = new Set<string>();
    for (const file of documents) {
      if (
        !file ||
        file.archivedAt ||
        !scope.includes(file.data.accountId) ||
        !file.data.storageKey.startsWith(`ams-documents/${tenant}/`)
      )
        invalid("Choose original documents from this account.");
      const output = file.data.submissionOutput;
      if (output) {
        if (
          output.type !== "form" ||
          !output.form ||
          output.opportunityId !== id
        )
          invalid("Choose a reviewed form from this opportunity.");
        const template = await get(
          "applicationtemplates",
          output.form.templateId,
        );
        activeApplication(template, output.form);
        const edition = applicationTitle(template.data);
        if (editions.has(edition))
          invalid("Choose one reviewed copy per form edition.");
        editions.add(edition);
        if (
          output.form.sourceHash !== sources(output.form, template).sourceHash
        )
          throw new AmsError(
            409,
            "stale_form",
            "Application information changed. Prepare a fresh form before including it.",
          );
      } else if (!d.documentIds.includes(file.id))
        invalid("Choose documents linked to this opportunity.");
      preview.attachments.push({
        name: attachmentName(file, files.length),
        bytes: file.data.bytes,
        ...(file.data.mediaType === HEIC ? { jpegOf: file.data.name } : {}),
      });
      files.push(file);
    }
    if (
      files.filter((file) => file.data.mediaType === HEIC).length > MAX_PHOTOS
    )
      invalid(
        `Include up to ${MAX_PHOTOS} iPhone (HEIC) photos in one packet.`,
      );
    if (files.reduce((total, f) => total + f.data.bytes, 0) >= MAX_PACKET_BYTES)
      throw new AmsError(
        413,
        "packet_size",
        "Keep the complete packet under 20 MB.",
      );
  } else {
    distinct(selection.options.map((o) => o.marketId));
    // A premium nobody filled in is saved as zero.
    preview.currentPremiumCents =
      (selection.includeCurrentPremium && d.currentPremiumCents) || null;
    preview.currentCovers = expiring
      ? termLength(expiring.data.effectiveDate, expiring.data.expirationDate)
      : monthsLong(selection.currentMonths);
    const options = selection.options.map((option) => {
      const market = d.markets.find((m) => m.id === option.marketId);
      if (!market || market.status !== "quoted" || market.premiumCents === null)
        invalid(
          "Only current quotes with a premium can appear in the comparison.",
        );
      return {
        // The carrier heading is one line of input, even for pasted names.
        carrier: market.carrier.replace(/\s+/g, " "),
        premiumCents: market.premiumCents,
        covers: monthsLong(option.months),
        terms: option.terms,
      };
    });
    const current = await selectionPrice(repository, tenant, deal, scope);
    const price = current?.price;
    const own = options.filter((o) => current?.incumbent(o.carrier));
    // A quote copied to a renewal is now reviewed once, with the offer's dates and wording.
    if (
      (price?.source.kind === "policies" && own.length) ||
      (price?.quote && selection.options.some((o) => o.marketId === price.quote?.marketId))
    )
      throw new AmsError(
        409,
        "review_changed",
        "Review the current carrier's recorded renewal price instead of the earlier quote.",
      );
    if (selection.stay) {
      if (!current || !price || price.stale)
        invalid(
          "Record the current carrier's renewal price again before you include it.",
        );
      if (
        selection.stay.sourceVersion !== price.source.version ||
        (price.coverage !== "matches" && selection.stay.terms === MATCHING_COVERAGE)
      )
        throw new AmsError(
          409,
          "review_changed",
          "Refresh the renewal and review the current coverage and wording again.",
        );
      if (price.document) {
        const file = await get("documents", price.document.id);
        if (
          !file ||
          file.archivedAt ||
          file.version !== price.document.version ||
          !scope.includes(file.data.accountId) ||
          (file.data.policyId && file.data.policyId !== expiring?.id)
        )
          throw new AmsError(
            409,
            "review_changed",
            "Record the renewal offer again with a current document.",
          );
      }
      if (price.coverage === "changed" && !selection.stay.terms)
        invalid("Say what changes if the client stays with the current carrier.");
      if (price.quote) {
        if (!selection.stay.terms || (!price.covers && !selection.stay.months))
          invalid("Enter the terms and length of the quoted renewal.");
        const { marketId, effectiveDate, expirationDate } = price.quote;
        linkedQuote = {
          marketId,
          terms: selection.stay.terms,
          offer: { version: price.source.version, effectiveDate, expirationDate },
          ...(!price.covers && selection.stay.months && { months: selection.stay.months }),
        };
      }
      staySource = { ...price.source, accountEpoch: current.accountEpoch };
      preview.options = [
        {
          carrier: price.carrier.replace(/\s+/g, " "),
          premiumCents: price.premiumCents,
          covers: price.covers || monthsLong(selection.stay.months),
          terms: selection.stay.terms,
          stay: true,
        },
        ...options,
      ];
    } else {
      // Only use a quote as the fallback when no recorded renewal price exists.
      if (current?.renewal && own.length) {
        staySource = {
          kind: "renewals",
          id: current.renewal.id,
          version: current.renewal.version,
          accountEpoch: current.accountEpoch,
        };
      }
      if (!price && own.length === 1 && current?.renewal) {
        preview.options = [
          { ...own[0], stay: true },
          ...options.filter((option) => option !== own[0]),
        ];
      } else preview.options = options;
    }
    if (!linkedQuote && !options.length) invalid("Choose a quote to compare.");
    preview.notice = `${priceBasis(preview)} ${preview.notice}`;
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
    ...(form && { pdfHash: fileHash(form.pdf), origin: form.origin }),
  });
  return {
    form,
    staySource,
    linkedQuote,
    preview,
    reviewHash,
    files,
    deal,
    accountVersion,
    workspaceVersion,
    accountId: account.id,
  };
}
