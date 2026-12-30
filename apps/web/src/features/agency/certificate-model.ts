import {
  amsPolicyStatusAt,
  certificateOrder,
  certificateValues,
  fieldText,
  formDate,
  isCertificateSource,
  marksHolderStatus,
  namesHolder,
  plainWords,
  saysHolderStatus,
  unlistedItems,
  unprintedPolicies,
  type AmsItem,
  type AmsRecord,
} from "@openams/contracts";
import { sameAccount } from "./account-identity-model";
import { findAccount, type Book } from "./model";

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

/* -------------------------------------------- what a field's name says it holds */

/** The parts of a PDF's field names that only say which page or form they are on. */
const CONTAINER = /^(f|p|form|page|topmostsubform|#?subform)\d*$/i;
/** "F[0].P1[0].Insurer_FullName_A[0]" as " insurer full name a ". */
const wordsOf = (pdfKey: string) =>
  ` ${pdfKey
    .replace(/\[\d+\]/g, "")
    .split(".")
    .filter((part) => !CONTAINER.test(part))
    .join(" ")
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .toLowerCase()
    .trim()} `;
type Rules = readonly (readonly [pattern: RegExp, source: string])[];
const first = (text: string, rules: Rules) =>
  rules.find(([pattern]) => pattern.test(text))?.[1];
const ADDRESS: Rules = [
  [/ city (.* )?(state|st|province) (.* )?(zip|postal) /, "cityLine"],
  [/ (line|address|addr|street) (.* )?(one|1) /, "line1"],
  [/ (line|address|addr|street) (.* )?(two|2) | suite | unit /, "line2"],
  [/ city /, "city"],
  [/ (state|province) /, "state"],
  [/ (zip|postal) /, "postalCode"],
];
/** A name and address: a box for each part, for the address, for the name, or for both. */
function partySource(
  text: string,
  prefix: string,
  [both, name, address]: readonly [string, string, string],
  /** What is left of the name of a box that is about the whole of them. */
  whole: RegExp,
) {
  const part = first(text, ADDRESS);
  if (part) return `${prefix}.${part}`;
  if (/ address /.test(text)) return / name /.test(text) ? both : address;
  if (/ name /.test(text)) return name;
  return whole.test(text) ? both : undefined;
}
const TERM: Rules = [
  [/ policy (number|no) | number identifier /, "number"],
  [/ (effective|eff) /, "effective"],
  [/ (expiration|expires|expiry|exp) /, "expires"],
  [/ (insurer|insr|company) (.* )?(letter|ltr) /, "letter"],
];
const EMPLOYERS: Rules = [
  [/ accident /, "accident"],
  [/ employee /, "employee"],
  [/ disease (.* )?(policy|limit) /, "policy"],
];
/** Sections of a certificate, and the limits each one prints. */
const LINES: readonly (readonly [name: RegExp, key: string, limits: Rules])[] = [
  [/ (umbrella|excess) /, "umbrella", [
    [/ occurrence /, "occurrence"],
    [/ aggregate /, "aggregate"],
    [/ (retention|deductible) /, "retention"],
  ]],
  [/ (workers? comp\w*|employers? liability|wc) /, "wc", EMPLOYERS],
  [/ e ?l /, "wc", EMPLOYERS],
  [/ (automobiles?|autos?|vehicles?|combined single|bodily injury) /, "auto", [
    [/ combined single /, "combined"],
    [/ bodily injury (.* )?person /, "bodilyPerson"],
    [/ bodily injury (.* )?accident /, "bodilyAccident"],
    [/ property damage /, "damage"],
  ]],
  [/ (general liability|cgl|gl|premises|rented|advertising|adv|products|general aggregate|med(ical)? exp\w*) /, "gl", [
    [/ (premises|rented) /, "premises"],
    [/ med(ical)? /, "medical"],
    [/ (personal|advertising|adv) /, "personal"],
    [/ products /, "products"],
    [/ aggregate /, "aggregate"],
    [/ occurrence /, "occurrence"],
  ]],
  [/ other (.* )?policy /, "other", []],
];
const INSURER = / (insurer|carrier|insurance company) (.* )?([a-f]) /;
function suggested(pdfKey: string, multiline: boolean): string | undefined {
  const text = wordsOf(pdfKey);
  // A choice, a promise or a signature is a person's, whatever its name.
  if (/ (signature|signed|sign|indicator|additional|addl|subrogation|waiver|representative) /.test(text))
    return;
  if (multiline && / (operations|remarks?) /.test(text))
    return "cert.description";
  if (/ holder /.test(text))
    return / e ?mail /.test(text)
      ? "cert.holderEmail"
      : partySource(
          text,
          "cert.holder",
          ["cert.holder", "cert.holderName", "cert.holderAddress"],
          /^ (the )?(certificate )?holder( [a-z])? $/,
        );
  for (const [name, key, limits] of LINES)
    if (name.test(text)) {
      const fact = first(text, TERM) ?? first(text, limits);
      return fact && `${key}.${fact}`;
    }
  if (/ naic /.test(text) || INSURER.test(text)) {
    const letter = / ([a-f]) $/.exec(text)?.[1] ?? INSURER.exec(text)?.[3];
    return letter && !/ (letter|ltr) /.test(text)
      ? `insurer.${letter.toUpperCase()}.${/ naic /.test(text) ? "naic" : "name"}`
      : undefined;
  }
  if (/ insured /.test(text))
    return / (phone|telephone) /.test(text)
      ? "insured.phone"
      : / e ?mail /.test(text)
        ? "insured.email"
        : partySource(
            text,
            "insured",
            ["insured", "insured.name", "insured.address"],
            /^ (the )?(named )?insured( [a-z])? $/,
          );
  if (/ (producer|agency|agent|broker) /.test(text)) {
    // Its own number with a carrier or a state, unlike the code in an address.
    if (/ (fax|license|identifier|customer) |(?<! (postal|province|state|zip)) code /.test(text))
      return;
    if (/ (phone|telephone) /.test(text)) return "agencyPhone";
    if (/ e ?mail /.test(text)) return "agencyEmail";
    // The contact is a person at the agency, not the agency.
    return / contact /.test(text)
      ? undefined
      : partySource(
          text,
          "agency",
          ["agency.block", "agency", "agency.address"],
          /^ (the )?(producer|agency|agent|broker)( [a-z])? $/,
        );
  }
  if (/ (effective|expiration|expires|birth) /.test(text)) return;
  if (/ (completion|certificate|issued?) (.* )?date | date (issued|prepared) |^ date( [a-z])? $/.test(text))
    return "cert.date";
}
/**
 * A first guess at what fills each field, from the PDF's names for them. It is only ever
 * shown to a manager to check against the printed form: nothing is filled from it until
 * they save it as the form's mapping.
 */
export const suggestMapping = (template: Template) =>
  template.fields.map(({ pdfKey, type, multiline }, index) => {
    const known = templateMapping(template)[index];
    if (template.mapping || type === "checkbox" || known !== "manual")
      return known;
    const guess = suggested(pdfKey, multiline);
    return guess && isCertificateSource(guess) ? guess : "manual";
  });

type Subject = "signer" | "status" | "holder" | "policies" | "parties";
const SUBJECTS: readonly (readonly [name: RegExp, subject: Subject])[] = [
  [/ (signature|signed|signer|representative) /, "signer"],
  [/ (operations|remarks?) /, "holder"],
  [/ (additional|addl|insd|subrogation|subr|waiver|waived|wvd) /, "status"],
  [/ holder /, "holder"],
  ...LINES.map(([name]) => [name, "policies"] as const),
  [
    / (polic(y|ies)|coverages?|limits?|occurrence|aggregate|deductible|retention|effective|eff|expiration|expires|expiry|exp|claims made|statut\w*|insurer|insr|carrier|naic) /,
    "policies",
  ],
  [/ (certificate|revision|description|project|job|loan|contract) /, "holder"],
  [/ (insured|producer|agency|agent|broker) /, "parties"],
];
/** What a field is about: from what fills it or, when nothing does, from its names. */
function subjectOf(field: Field, source: string): Subject | undefined {
  if (source !== "manual")
    return source.startsWith("cert.")
      ? "holder"
      : /^(agency|insured)/.test(source)
        ? "parties"
        : "policies";
  if (rowOf(field) >= 0) return "status";
  for (const name of [field.pdfKey, `${field.section} ${field.label}`]) {
    const text = wordsOf(name);
    const found = SUBJECTS.find(([pattern]) => pattern.test(text));
    if (found) return found[1];
  }
}
/** A place for the name of the person issuing the certificate. */
export const isSigner = (field: Field) =>
  field.type === "text" &&
  subjectOf(field, "manual") === "signer" &&
  !/ (date|title|phone|e ?mail) /.test(wordsOf(field.pdfKey));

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
  const { values, on, places } = certificateValues({
    certificate,
    policies,
    ...source,
  });
  const mapping = templateMapping(template);
  const fields: Record<string, string> = {};
  template.fields.forEach(({ pdfKey, multiline }, index) => {
    const value =
      values[mapping[index]] ??
      (joins(template, pdfKey) ? JOINED[pdfKey](values, policies) : "");
    if (value) fields[pdfKey] = fieldText(value, multiline);
  });
  return {
    fields,
    unlisted: unlistedItems(mapping, on),
    unprinted: unprintedPolicies(mapping, places),
  };
}
/** Two fields we recognize that hold more than one fact. */
const JOINED: Record<
  string,
  (
    values: Record<string, string>,
    policies: AmsRecord<"policies">["data"][],
  ) => string
> = {
  "EACH OCCURRENCE_2": (values) =>
    values["umbrella.effective"]
      ? `${values["umbrella.effective"]}  ${values["umbrella.expires"]}`
      : "",
  policies: (_, policies) =>
    policies
      .map(
        (policy) =>
          `${policy.number} | ${policy.carrier} | ${formDate(policy.effectiveDate)} to ${formDate(policy.expirationDate)}`,
      )
      .join("\n"),
};
const joins = ({ mapping }: Template, pdfKey: string) =>
  !mapping && Object.hasOwn(JOINED, pdfKey);

/* ------------------------------------------------------- making a certificate */

export type Certificate = AmsRecord<"certificates">;
export type Policy = AmsRecord<"policies">;
export type Form = AmsRecord<"certificatetemplates">;
export type Holder = Pick<
  Certificate["data"],
  "holderId" | "holderName" | "holderAddress" | "holderEmail"
>;
/** What a person has chosen and typed. The rest comes from the records each time. */
export interface CertificateDraft extends Holder {
  accountId: string;
  policyIds: string[];
  description: string;
  serviceId: string | null;
  templateId: string;
  /** Boxes ticked for a policy, by the box's label. They stay with the policy. */
  marks: Record<string, string[]>;
  /** Fields filled in or typed over by hand, by the PDF's name for them. */
  typed: Record<string, string | boolean>;
}
/** What opens the certificate screen: a request on file, or an account and some details. */
export interface CertificateStart {
  record?: Certificate;
  accountId?: string;
  initial?: Partial<CertificateDraft>;
  /** The request in the words it came in, to read. None of it prints by itself. */
  asked?: string;
  /** The client portal request that asked for it. */
  portalRequestId?: string;
}
/** The part of a draft that goes on the certificate's record. */
export const requestOf = ({
  accountId,
  policyIds,
  holderId,
  holderName,
  holderAddress,
  holderEmail,
  description,
  serviceId,
}: CertificateDraft) => ({
  accountId,
  policyIds,
  holderId,
  holderName: holderName.trim(),
  holderAddress,
  holderEmail: holderEmail.trim(),
  description,
  serviceId,
});
export const NO_HOLDER: Holder = {
  holderId: null,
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

/** Forms the agency can use: the one it used last, then the ones that fill themselves in. */
export function usableForms(book: Book): Form[] {
  const used = new Map<string, string>();
  for (const { data, updatedAt } of (book.certificates || []) as Certificate[]) {
    const id = data.preparation?.templateId;
    if (id && (used.get(id) ?? "") < updatedAt) used.set(id, updatedAt);
  }
  const lately = (form: Form) => used.get(form.id) ?? "";
  return ((book.certificatetemplates || []) as Form[])
    .filter((form) => !form.archivedAt && !form.data.revokedAt)
    .sort(
      (a, b) =>
        lately(b).localeCompare(lately(a)) ||
        Number(Boolean(b.data.mapping)) - Number(Boolean(a.data.mapping)) ||
        b.createdAt.localeCompare(a.createdAt),
    );
}
const inOrder = (policies: Policy[]) =>
  certificateOrder(
    policies.map((policy) => ({ line: policy.data.line, policy })),
  ).map(({ policy }) => policy);
/** The account's policies in force, as a certificate lists them. */
export const policiesInForce = (book: Book, accountId: string, day: string) =>
  inOrder(
    ((book.policies || []) as Policy[]).filter(
      (policy) =>
        !policy.archivedAt &&
        sameAccount(book, policy.data.accountId, accountId) &&
        amsPolicyStatusAt(policy.data, day) === "active",
    ),
  );
/** The chosen policies that are on file, in the same order. */
export const chosenPolicies = (book: Book, ids: readonly string[]) =>
  inOrder(
    ((book.policies || []) as Policy[]).filter((policy) =>
      ids.includes(policy.id),
    ),
  );

const savedHolders = (book: Book) =>
  ((book.certificateholders || []) as AmsRecord<"certificateholders">[])
    .filter(({ archivedAt }) => !archivedAt)
    .sort((a, b) => a.data.name.localeCompare(b.data.name))
    .map(
      ({ id, data }): Holder => ({
        holderId: id,
        holderName: data.name,
        holderAddress: data.address,
        holderEmail: data.email,
      }),
    );
/** A saved holder prints as it is on file now. One no longer on file was typed in. */
export function currentHolder(
  draft: CertificateDraft,
  book: Book,
): CertificateDraft {
  if (!draft.holderId || !book.certificateholders) return draft;
  const saved = savedHolders(book).find(
    ({ holderId }) => holderId === draft.holderId,
  );
  return { ...draft, ...(saved ?? { holderId: null }) };
}
const holderKey = ({
  holderName,
  holderAddress,
}: Pick<Holder, "holderName" | "holderAddress">) =>
  [holderName, holderAddress.line1, holderAddress.city]
    .join("|")
    .toLowerCase()
    .replace(/[^a-z0-9|]+/g, "");
const holderPlace = ({ holderAddress: { line1, city, state } }: Holder) =>
  [line1, [city, state].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
/** Holders this client had certificates made out to, then the ones the agency saved. */
export function holderChoices(book: Book, accountId: string) {
  const choices = new Map<
    string,
    { id: string; label: string; detail: string; holder: Holder }
  >();
  const add = (holder: Holder, from: string) => {
    const id = holder.holderId ?? holderKey(holder);
    if (!holder.holderName || choices.has(id)) return;
    choices.set(id, {
      id,
      label: holder.holderName,
      detail: [from, holderPlace(holder)].filter(Boolean).join(" · "),
      holder,
    });
  };
  const saved = savedHolders(book).map((holder) => ({
    holder,
    key: holderKey(holder),
  }));
  const earlier = ((book.certificates || []) as Certificate[])
    .filter(
      ({ data, archivedAt }) =>
        !archivedAt && sameAccount(book, data.accountId, accountId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const { data } of earlier) {
    const { holderName, holderAddress, holderEmail } = data;
    // The agency keeps a saved holder's details right, so they stand in for the old ones.
    const onFile = saved.filter(({ key }) => key === holderKey(data));
    for (const { holder } of onFile) add(holder, "Saved holder");
    if (!onFile.length)
      add({ holderId: null, holderName, holderAddress, holderEmail }, "Used before");
  }
  for (const { holder } of saved) add(holder, "Saved holder");
  return [...choices.values()];
}

type Field = Template["fields"][number];
/** Which listed policy a box belongs to, on forms with the same boxes in every row. */
const rowOf = ({ type, section }: Field) => {
  const row = type === "checkbox" && /^Policy (\d+)$/.exec(section);
  return row ? Number(row[1]) - 1 : -1;
};
/** The boxes a form has beside the policy in this place. */
export const rowBoxes = ({ fields }: Template, place: number) =>
  fields.filter((field) => rowOf(field) === place);
/** Fields nothing fills, apart from the boxes beside each policy. */
export const handFields = (template: Template) => {
  const mapping = templateMapping(template);
  return template.fields.filter(
    (field, index) =>
      mapping[index] === "manual" &&
      rowOf(field) < 0 &&
      !joins(template, field.pdfKey),
  );
};
/**
 * What has a place of its own on the screen: the holder and the description. They are
 * changed there, so the form can never name someone else than the certificate's record.
 */
const enteredAbove = (source: string) => /^cert\.(holder|description)/.test(source);
/** The fields that can be changed on the form itself, with this many policies on it. */
export const openFields = (template: Template, policies: number) => {
  const mapping = templateMapping(template);
  return template.fields.filter(
    (field, index) =>
      !enteredAbove(mapping[index]) &&
      // A box beside a policy is ticked with its policy.
      (rowOf(field) < 0 || rowOf(field) >= policies),
  );
};

type Sources = Omit<Parameters<typeof certificateFields>[0], "certificate" | "template" | "policies"> & {
  policies: Policy[];
};
/** Every field of the form: what a person typed, or else what the records say. */
export function builtFields(
  draft: CertificateDraft,
  template: Template,
  { policies, ...sources }: Sources,
) {
  const records = certificateFields({
    template,
    certificate: draft as unknown as Certificate["data"],
    policies: policies.map((policy) => policy.data),
    ...sources,
  });
  const fromRecords = (field: Field) => {
    if (field.type === "text") return records.fields[field.pdfKey] ?? "";
    const policy = policies[rowOf(field)];
    return Boolean(policy && draft.marks[policy.id]?.includes(field.label));
  };
  const mapping = templateMapping(template);
  const typed = template.fields.flatMap(({ pdfKey }, index) =>
    pdfKey in draft.typed && !enteredAbove(mapping[index]) ? [pdfKey] : [],
  );
  const fields = Object.fromEntries(
    template.fields.map((field) => [
      field.pdfKey,
      typed.includes(field.pdfKey)
        ? draft.typed[field.pdfKey]
        : fromRecords(field),
    ]),
  );
  const text = plainWords(
    Object.values(fields)
      .filter((value) => typeof value === "string")
      .join(" "),
  );
  const missing = (value: string) =>
    !` ${text} `.includes(` ${plainWords(value)} `);
  return {
    fields,
    /** The fields that say what a person typed. */
    typed,
    unlisted: records.unlisted,
    /** Chosen policies the form doesn't show. */
    unprinted: (template.mapping
      ? records.unprinted
      : policies.map((policy) => policy.data)
    ).filter(({ number }) => missing(number)),
    /** What was entered for the form but appears nowhere on it. */
    unshown: [
      ...(missing(draft.holderName) ? ["holder" as const] : []),
      ...(plainWords(draft.description) && missing(draft.description)
        ? ["description" as const]
        : []),
    ],
  };
}

/** Where a person starts: a saved draft as they left it, or the details already known. */
export function startDraft(
  { record, accountId = "", initial }: CertificateStart,
  book: Book,
  day: string,
): CertificateDraft {
  const forms = usableForms(book);
  if (record) {
    const { data } = record;
    const form = forms.find(({ id }) => id === data.preparation?.templateId);
    return {
      accountId: data.accountId,
      policyIds: data.policyIds,
      holderId: data.holderId,
      holderName: data.holderName,
      holderAddress: data.holderAddress,
      holderEmail: data.holderEmail,
      description: data.description,
      serviceId: data.serviceId,
      templateId: (form ?? forms[0])?.id ?? "",
      ...(form ? savedAnswers(record, form, book) : { marks: {}, typed: {} }),
    };
  }
  const account = initial?.accountId ?? accountId;
  const inForce = policiesInForce(book, account, day).map(({ id }) => id);
  // The policies on this client's last certificate are usually the ones on the next.
  const last = ((book.certificates || []) as Certificate[])
    .filter(
      ({ data }) =>
        data.status === "issued" && sameAccount(book, data.accountId, account),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const usual = inForce.length === 1 ? inForce : (last?.data.policyIds ?? []);
  return {
    ...NO_HOLDER,
    description: "",
    serviceId: null,
    templateId: forms[0]?.id ?? "",
    marks: {},
    typed: {},
    ...initial,
    accountId: account,
    policyIds: (initial?.policyIds?.length ? initial.policyIds : usual).filter(
      (id) => inForce.includes(id),
    ),
  };
}
/**
 * What a person had ticked or typed on a saved draft. Everything else is read again, so a
 * draft never brings back an old date, address or limit. What was typed over the client's
 * or a policy's details goes too once those have changed.
 */
function savedAnswers(
  { data }: Certificate,
  form: Form,
  book: Book,
): Pick<CertificateDraft, "marks" | "typed"> {
  const { fields, typed: byHand, accountVersion, policyVersions } =
    data.preparation!;
  const unchanged =
    findAccount(book, data.accountId)?.version === accountVersion &&
    policyVersions.every(({ id, version }) =>
      book.policies?.some((row) => row.id === id && row.version === version),
    );
  const mapping = templateMapping(form.data);
  const marks: Record<string, string[]> = {};
  const typed: Record<string, string | boolean> = {};
  form.data.fields.forEach((field, index) => {
    const { pdfKey, label } = field;
    const value = fields[pdfKey];
    const policy = policyVersions[rowOf(field)];
    if (policy) {
      if (value === true) (marks[policy.id] ??= []).push(label);
      return;
    }
    if (value === undefined || mapping[index].startsWith("cert.")) return;
    const filled = mapping[index] !== "manual" || joins(form.data, pdfKey);
    // A draft from before these were listed says only what the fields nothing fills hold.
    const theirs = byHand ? byHand.includes(pdfKey) : !filled && Boolean(value);
    if (theirs && (!filled || unchanged)) typed[pdfKey] = value;
  });
  return { marks, typed };
}

/** The draft with only some of what was typed on its form. */
const keepTyped = (
  draft: CertificateDraft,
  template: Template | undefined,
  holds: (field: Field, source: string, value: string | boolean) => boolean,
): CertificateDraft => {
  const mapping = template ? templateMapping(template) : [];
  return {
    ...draft,
    typed: Object.fromEntries(
      (template?.fields ?? []).flatMap((field, index) => {
        const value = draft.typed[field.pdfKey];
        return value !== undefined && holds(field, mapping[index], value)
          ? [[field.pdfKey, value]]
          : [];
      }),
    ),
  };
};
/** The records say something else now, so what was typed over them goes. */
export const withoutOverrides = (
  draft: CertificateDraft,
  template: Template | undefined,
) => keepTyped(draft, template, (_, source) => source === "manual");
/** What was typed about some policies no longer fits another choice of them. */
export const withPolicies = (
  draft: CertificateDraft,
  template: Template | undefined,
  policyIds: string[],
): CertificateDraft => ({
  ...keepTyped(
    draft,
    template,
    (field, source) =>
      !["policies", "status"].includes(subjectOf(field, source) ?? ""),
  ),
  policyIds,
});
/**
 * The same policies for someone else. Only what is true whoever holds the certificate
 * stays: who signs it, and what was typed about the policies, the insured or the agency.
 */
export const forAnotherHolder = (
  draft: CertificateDraft,
  template: Template | undefined,
  /** The insured's own names, which are not wording about the holder. */
  insured: readonly string[],
): CertificateDraft => ({
  ...keepTyped(draft, template, (field, source, value) => {
    const subject = subjectOf(field, source);
    return (
      subject === "signer" ||
      ((subject === "policies" || subject === "parties") &&
        !marksHolderStatus(field, value) &&
        (typeof value !== "string" ||
          (!namesHolder(value, draft) && !saysHolderStatus(value, insured))))
    );
  }),
  ...NO_HOLDER,
  description: "",
  serviceId: null,
  marks: {},
});
/** The first thing still missing, or nothing. */
export const draftProblem = (draft: CertificateDraft) =>
  !draft.accountId
    ? "Choose the client."
    : !draft.policyIds.length
      ? "Choose at least one policy to show."
      : !draft.holderName.trim()
        ? "Enter who the certificate is for."
        : !draft.templateId
          ? "Choose a form."
          : "";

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
