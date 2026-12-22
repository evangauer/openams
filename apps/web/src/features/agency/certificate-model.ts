import {
  certificateValues,
  fieldText,
  formDate,
  unlistedItems,
  type AmsItem,
  type AmsRecord,
} from "@openams/contracts";

const wc =
  "ANY PROPRIETORPARTNEREXECUTIVE OFFICERMEMBER EXCLUDED WORKERS COMPENSATION AND EMPLOYERS LIABILITY If yes describe under SPECIAL PROVISIONS below";
/**
 * Field names some certificate PDFs use, and what fills them. A template an agency has
 * mapped uses its own mapping instead.
 */
const KNOWN: Record<string, string> = {
  "Date Top": "cert.date",
  PRODUCER: "agency",
  INSURED: "insured",
  "Certificat Holder": "cert.holder",
  "DESCRIPTION OF OPERATIONS  LOCATIONS  VEHICLES  EXCLUSIONS ADDED BY ENDORSEMENT  SPECIAL PROVISIONS":
    "cert.description",
  "Insurer A Coverage": "insurer.A.name",
  "Insurer B Coverage": "insurer.B.name",
  "Insurer C Coverage": "insurer.C.name",
  "Insurer D Coverage": "insurer.D.name",
  "Insurer E Coverage": "insurer.E.name",
  "POLICY NUMBERRow1": "gl.number",
  "EACH OCCURRENCE Effective Date": "gl.effective",
  "Each Occurrence Expiration Date": "gl.expires",
  "INSR LTRRow1": "gl.letter",
  "POLICY NUMBERRow2": "auto.number",
  "COMBINED SINGLE LIMIT Effective Date": "auto.effective",
  "COMBINED SINGLE LIMIT Expiration Date": "auto.expires",
  "INSR LTRRow2": "auto.letter",
  "POLICY NUMBERRow4": "umbrella.number",
  "INSR LTRRow4": "umbrella.letter",
  [`POLICY NUMBER${wc}`]: "wc.number",
  [`POLICY EFFECTIVE DATE MMDDYY${wc}`]: "wc.effective",
  [`POLICY EXPIRATION DATE MMDDYY${wc}`]: "wc.expires",
  "INSR LTRRow5": "wc.letter",
  // Plain names, for a form an agency makes itself.
  insured: "insured.name",
  agency: "agency",
  holder: "cert.holderName",
  holder_email: "cert.holderEmail",
  description: "cert.description",
  date: "cert.date",
};
type Template = AmsRecord<"certificatetemplates">["data"];
/** What fills each field: the agency's own mapping, or the names we recognize. */
export const templateMapping = ({ fields, mapping }: Template) =>
  mapping ??
  fields.map(({ pdfKey, type }) =>
    type === "text" && Object.hasOwn(KNOWN, pdfKey) ? KNOWN[pdfKey] : "manual",
  );

/**
 * What the records say for each of a template's fields. Checkboxes, additional-insured
 * wording, cancellation promises and signatures are always left to a person.
 */
export function certificateFields({
  template,
  certificate,
  policies,
  ...source
}: {
  template: Template;
  certificate: AmsRecord<"certificates">["data"];
  account: AmsRecord<"accounts">["data"];
  workspace?: AmsRecord<"workspace">["data"];
  agency: string;
  policies: AmsRecord<"policies">["data"][];
  items: AmsItem[];
  date: string;
}) {
  const { values, on } = certificateValues({ certificate, policies, ...source });
  const mapping = templateMapping(template);
  const fields: Record<string, string> = {};
  template.fields.forEach(({ pdfKey, multiline }, index) => {
    const value =
      values[mapping[index]] ??
      (template.mapping ? "" : named(pdfKey, values, policies));
    if (value) fields[pdfKey] = fieldText(value, multiline);
  });
  return { fields, unlisted: unlistedItems(mapping, on) };
}
/** Two recognized fields that hold more than one fact. */
function named(
  pdfKey: string,
  values: Record<string, string>,
  policies: AmsRecord<"policies">["data"][],
) {
  if (pdfKey === "EACH OCCURRENCE_2" && values["umbrella.effective"])
    return `${values["umbrella.effective"]}  ${values["umbrella.expires"]}`;
  if (pdfKey === "policies")
    return policies
      .map(
        (policy) =>
          `${policy.number} | ${policy.carrier} | ${formDate(policy.effectiveDate)} to ${formDate(policy.expirationDate)}`,
      )
      .join("\n");
  return "";
}

/** Goes to whoever asked for the certificate, so it says only what the PDF shows. */
export const certificateEmail = (
  certificate: AmsRecord<"certificates">,
  insured: string,
) => ({
  subject: `Certificate of insurance: ${insured}`.slice(0, 500),
  body: `Hello,

Please find attached the certificate of insurance for ${insured}, issued to ${certificate.data.holderName}. The certificate and the policy terms describe the coverage.

Please let us know if anything needs to change.`,
});
