/**
 * Whether an issued certificate can be copied for someone else, and what the copy says.
 * A copy reuses every field a person reviewed and changes only the holder and the date.
 * So anything that would be wrong for another holder, or that gives the holder a status
 * of their own, rules it out until staff issue a fresh certificate.
 */
import {
  fieldText,
  formDate,
  holderValues,
  marksHolderStatus,
  namesHolder,
  plainWords as words,
  saysHolderStatus,
  type AmsData,
} from "@openams/contracts";

type Template = AmsData<"certificatetemplates">;
type Answers = Record<string, string | boolean>;
export type Holder = Pick<
  AmsData<"certificates">,
  "holderName" | "holderAddress" | "holderEmail"
>;
/** The boxes a copy changes. */
export interface CopyPlan {
  /** Those that hold the holder's name and address, and nothing else. */
  holderKeys: string[];
  /** Whether the form has a place for a suite or unit. Not every form does. */
  suite: boolean;
}

/* ------------------------------------------------------ the holder's own boxes */

/** What the boxes a form keeps for the holder say about one, by the PDF's field names. */
function holderBoxes({ fields, mapping }: Template, holder: Holder) {
  const values = holderValues(holder);
  return Object.fromEntries(
    fields.flatMap(({ pdfKey, multiline }, index) => {
      const value = values[mapping?.[index] ?? ""];
      return value === undefined ? [] : [[pdfKey, fieldText(value, multiline)]];
    }),
  );
}
/** Whether the holder's boxes on the form say what is on record about the holder. */
export const holderMatches = (
  template: Template,
  holder: Holder,
  answers: Answers,
) =>
  Object.entries(holderBoxes(template, holder)).every(
    ([key, value]) => words(String(answers[key] ?? "")) === words(value),
  );
const ADDRESS = ["line1", "line2", "city", "state", "postalCode"];
const PRINTS: Record<string, readonly string[]> = {
  "cert.holder": ["name", ...ADDRESS],
  "cert.holderName": ["name"],
  "cert.holderAddress": ADDRESS,
  "cert.holder.cityLine": ["city", "state", "postalCode"],
  ...Object.fromEntries(ADDRESS.map((part) => [`cert.holder.${part}`, [part]])),
};
/** The parts of a holder's name and address a form has a place for. */
const placedParts = ({ mapping }: Template) =>
  new Set((mapping ?? []).flatMap((source) => PRINTS[source] ?? []));

/* ------------------------------------------------------------------- the copy */

/** What a copy of this certificate would change, or why staff can't offer one. */
export function copyPlan(
  template: Template,
  certificate: Holder,
  answers: Answers,
  /** The insured's own names, which are not wording about the holder. */
  insured: string[],
): CopyPlan | string {
  const { holderName, holderAddress } = certificate;
  const { line1, line2, city, state, postalCode } = holderAddress;
  if (!words(holderName) || !words(line1))
    return "It needs a holder with a street address before copies can be offered.";
  const text = Object.entries(answers).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  // Boxes the agency matched to the holder: together they print all of the name and
  // address, and each still says what is on record. On any other form, exactly one field
  // that holds the name and address and nothing more.
  const placed = placedParts(template);
  const mapped =
    ["name", "line1", "city", "state", "postalCode"].every((part) =>
      placed.has(part),
    ) &&
    (!line2 || placed.has("line2")) &&
    holderMatches(template, certificate, answers);
  const whole = words(
    [holderName, line1, line2, city, state, postalCode].join(" "),
  );
  const single = text.filter(([, value]) => words(value) === whole);
  if (!mapped && single.length !== 1)
    return "The holder's name and address are not in fields of their own on this form, so they cannot be replaced safely. A manager can match the form's fields to say which ones they are.";
  const holderKeys = mapped
    ? Object.keys(holderBoxes(template, certificate))
    : [single[0][0]];
  const rest = text.filter(([key]) => !holderKeys.includes(key));
  /** Filled by a person, on a form whose other fields say what fills them. */
  const byHand = (key: string) =>
    template.mapping?.[
      template.fields.findIndex(({ pdfKey }) => pdfKey === key)
    ] === "manual";
  const town = words([city, state, postalCode].join(" "));
  if (
    rest.some(
      ([key, value]) =>
        namesHolder(value, certificate) ||
        (mapped && byHand(key) && town && words(value) === town),
    )
  )
    return "Its wording names the original holder, so a copy for someone else would be wrong. Issue one without holder-specific wording to offer copies.";
  if (
    rest.some(([, value]) => saysHolderStatus(value, insured)) ||
    template.fields.some((field) => marksHolderStatus(field, answers[field.pdfKey]))
  )
    return "It gives the certificate holder a status of their own (additional insured, waiver, loss payee), which a copy would extend to any holder. Those go through a request.";
  return { holderKeys, suite: !mapped || placed.has("line2") };
}

/** The certificate's own date on forms nobody mapped. Policy dates are never touched. */
const DATE_FIELDS = new Set(["date", "date top", "certificate date"]);
/** The reviewed fields again, for another holder on another day. Nothing else changes. */
export function copyFields(
  template: Template,
  { holderKeys }: CopyPlan,
  reviewed: Answers,
  holder: Holder,
  date: string,
): Answers {
  const { fields, mapping } = template;
  const boxes = holderBoxes(template, holder);
  return Object.fromEntries(
    Object.entries(reviewed).map(([key, value]) => {
      const index = fields.findIndex(({ pdfKey }) => pdfKey === key);
      if (holderKeys.includes(key))
        return [
          key,
          boxes[key] ??
            fieldText(
              holderValues(holder)["cert.holder"],
              fields[index]?.multiline,
            ),
        ];
      const dated = mapping
        ? mapping[index] === "cert.date"
        : DATE_FIELDS.has(key.trim().toLowerCase());
      return [key, typeof value === "string" && dated ? formDate(date) : value];
    }),
  );
}
/** Stands in for whoever a copy is made out to. */
const ANYONE: Holder = {
  holderName: "",
  holderAddress: {
    line1: "",
    line2: "",
    city: "",
    state: "",
    postalCode: "",
    country: "US",
  },
  holderEmail: "",
};
/** Everything a copy prints besides its holder and date, to tell which certificates agree. */
export const copyWording = (
  template: Template,
  plan: CopyPlan,
  reviewed: Answers,
) =>
  JSON.stringify(
    Object.entries(
      copyFields(template, plan, reviewed, ANYONE, "2000-01-01"),
    ).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
