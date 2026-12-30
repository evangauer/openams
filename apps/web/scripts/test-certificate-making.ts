import assert from "node:assert/strict";
import type { AmsRecord } from "@openams/contracts";
import {
  builtFields,
  chosenPolicies,
  currentHolder,
  draftProblem,
  forAnotherHolder,
  handFields,
  holderChoices,
  isSigner,
  NO_HOLDER,
  openFields,
  policiesInForce,
  rowBoxes,
  startDraft,
  suggestMapping,
  usableForms,
  withoutOverrides,
  withPolicies,
  type Certificate,
  type CertificateDraft,
  type Form,
  type Policy,
} from "../src/features/agency/certificate-model";
import type { Book } from "../src/features/agency/model";
import {
  certificateRequestText,
  requestedHolder,
} from "../src/features/portal/certificate-request";

const DAY = "2026-12-29";
const address = (line1 = "", city = "", state = "", postalCode = "") =>
  ({ line1, line2: "", city, state, postalCode, country: "US" }) as const;
let clock = 0;
const row = (kind: string, id: string, data: object, more: object = {}) => {
  const at = new Date(Date.UTC(2026, 11, 1, 12, clock++)).toISOString();
  return { id, kind, version: `v-${id}`, revision: 1, archivedAt: null, createdAt: at, updatedAt: at, data, ...more } as unknown as AmsRecord;
};
type Field = Form["data"]["fields"][number];
const field = (pdfKey: string, more: Partial<Field> = {}): Field => ({
  pdfKey, label: pdfKey, section: "Form fields", type: "text", maxLength: 4000, multiline: false, ...more,
});

/* ------------------------------------------ the names designers give a form's fields */

const guesses: [name: string, source: string, more?: Partial<Field>][] = [
  ["F[0].P1[0].Form_CompletionDate_A[0]", "cert.date"],
  ["F[0].P1[0].Producer_FullName_A[0]", "agency"],
  ["F[0].P1[0].Producer_MailingAddress_LineOne_A[0]", "agency.line1"],
  ["F[0].P1[0].Producer_MailingAddress_PostalCode_A[0]", "agency.postalCode"],
  ["F[0].P1[0].Producer_ContactPerson_FullName_A[0]", "manual"],
  ["F[0].P1[0].Producer_ContactPerson_PhoneNumber_A[0]", "agencyPhone"],
  ["F[0].P1[0].Producer_FaxNumber_A[0]", "manual"],
  ["F[0].P1[0].NamedInsured_FullName_A[0]", "insured.name"],
  ["F[0].P1[0].NamedInsured_MailingAddress_CityName_A[0]", "insured.city"],
  ["F[0].P1[0].Insurer_FullName_B[0]", "insurer.B.name"],
  ["F[0].P1[0].Insurer_NAICCode_B[0]", "insurer.B.naic"],
  ["F[0].P1[0].GeneralLiability_InsurerLetterCode_A[0]", "gl.letter"],
  ["F[0].P1[0].Policy_GeneralLiability_PolicyNumberIdentifier_A[0]", "gl.number"],
  ["F[0].P1[0].Policy_GeneralLiability_EffectiveDate_A[0]", "gl.effective"],
  ["F[0].P1[0].GeneralLiability_EachOccurrence_LimitAmount_A[0]", "gl.occurrence"],
  ["F[0].P1[0].GeneralLiability_FireDamageRentedPremises_LimitAmount_A[0]", "gl.premises"],
  ["F[0].P1[0].GeneralLiability_MedicalExpense_LimitAmount_A[0]", "gl.medical"],
  ["F[0].P1[0].GeneralLiability_ProductsCompletedOperations_AggregateLimitAmount_A[0]", "gl.products"],
  ["F[0].P1[0].GeneralLiability_GeneralAggregate_LimitAmount_A[0]", "gl.aggregate"],
  ["F[0].P1[0].Vehicle_CombinedSingleLimit_LimitAmount_A[0]", "auto.combined"],
  ["F[0].P1[0].Vehicle_BodilyInjury_PerPersonLimitAmount_A[0]", "auto.bodilyPerson"],
  ["F[0].P1[0].ExcessUmbrella_Umbrella_AggregateAmount_A[0]", "umbrella.aggregate"],
  ["F[0].P1[0].Policy_WorkersCompensationAndEmployersLiability_ExpirationDate_A[0]", "wc.expires"],
  ["F[0].P1[0].WorkersCompensationEmployersLiability_EachAccidentLimitAmount_A[0]", "wc.accident"],
  ["F[0].P1[0].WorkersCompensationEmployersLiability_DiseaseEachEmployeeLimitAmount_A[0]", "wc.employee"],
  ["F[0].P1[0].CertificateOfLiabilityInsurance_OperationsRemarks_A[0]", "cert.description", { multiline: true }],
  ["F[0].P1[0].CertificateHolder_FullName_A[0]", "cert.holderName"],
  ["F[0].P1[0].CertificateHolder_MailingAddress_StateOrProvinceCode_A[0]", "cert.holder.state"],
  ["F[0].P1[0].CertificateHolder_CityStateZip_A[0]", "cert.holder.cityLine"],
  // A choice, a promise and a signature are a person's.
  ["F[0].P1[0].AuthorizedRepresentative_Signature_A[0]", "manual"],
  ["F[0].P1[0].GeneralLiability_AdditionalInsuredCode_A[0]", "manual"],
  ["F[0].P1[0].GeneralLiability_SubrogationWaivedCode_A[0]", "manual"],
  ["F[0].P1[0].GeneralLiability_OccurrenceIndicator_A[0]", "manual", { type: "checkbox" }],
  // A name that says nothing is left alone.
  ["Text12", "manual"],
  ["F[0].P1[0].Certificate_Number_A[0]", "manual"],
];
const named = { name: "Designed form", edition: "1", authorization: "Original fictional form", fields: guesses.map(([name, , more]) => field(name, more)) } as Form["data"];
const wrong = suggestMapping(named).flatMap((source, index) => source === guesses[index][1] ? [] : [`${guesses[index][0]}: ${source}, not ${guesses[index][1]}`]);
assert.deepEqual(wrong, [], "Field names are read the way a person would");
assert.deepEqual(
  suggestMapping({ ...named, fields: named.fields.slice(0, 2), mapping: ["manual", "insured.name"] }),
  ["manual", "insured.name"],
  "What a manager saved is never guessed over",
);

/* ------------------------------------------------------------------ an agency's book */

const policyData = (accountId: string, line: string, number: string, more: object = {}) => ({
  accountId, line, number, carrier: "Example Mutual", writingCarrier: "", status: "active", effectiveDate: "2026-03-01", expirationDate: "2027-03-01",
  coverages: [{ name: "Each occurrence", limit: "$1,000,000", deductible: "", notes: "" }], exposureIds: [], interests: [], ...more,
});
const policies = [
  row("policies", "wc", policyData("roofing", "Workers compensation", "DEMO-WC-1")),
  row("policies", "gl", policyData("roofing", "General liability", "DEMO-GL-1")),
  row("policies", "old", policyData("roofing", "General liability", "DEMO-GL-0", { effectiveDate: "2025-03-01", expirationDate: "2026-03-01" })),
  row("policies", "draft", policyData("roofing", "Commercial auto", "DEMO-CA-1", { status: "draft" })),
  row("policies", "bakery", policyData("bakery", "General liability", "DEMO-GL-7")),
] as Policy[];
// The boxes beside each policy have the same names on every row, as on the form OpenAMS draws.
const formFields = [
  field("Date"), field("Insured", { multiline: true }), field("Holder", { multiline: true }),
  ...[1, 2].flatMap((n) => [
    field(`P${n} number`, { section: `Policy ${n}` }),
    field(`P${n} limits`, { section: `Policy ${n}`, multiline: true }),
    field(`P${n} ai`, { section: `Policy ${n}`, type: "checkbox", label: "Additional insured" }),
  ]),
  field("Signed"),
  field("Mailed", { type: "checkbox" }),
];
const formMapping = ["cert.date", "insured", "cert.holder", "policy.1.number", "policy.1.coverages", "manual", "policy.2.number", "policy.2.coverages", "manual", "manual", "manual"];
const form = row("certificatetemplates", "form", { name: "Plain form", edition: "1", authorization: "Original", fields: formFields, mapping: formMapping }) as Form;
const accounts = [
  row("accounts", "roofing", { name: "Example Roofing", legalName: "", dba: "", address: address("5 Sample Road", "Albany", "NY", "12207") }),
  row("accounts", "bakery", { name: "Example Bakery", legalName: "", dba: "", address: address() }),
];
const certificate = (id: string, data: object, more: object = {}) =>
  row("certificates", id, { ...NO_HOLDER, accountId: "roofing", policyIds: ["gl"], description: "", serviceId: null, status: "issued", preparation: { templateId: "form" }, ...data }, more) as Certificate;
const book = {
  accounts, policies,
  certificatetemplates: [form],
  certificates: [
    certificate("first", { holderName: "Example Property LLC", holderAddress: address("1 Sample Plaza", "Albany", "NY", "12207"), holderEmail: "old@example.test" }),
    certificate("second", { holderName: "Example Property, LLC", holderAddress: address("1 Sample Plaza", "Albany", "NY", "12207"), holderEmail: "new@example.test", policyIds: ["gl", "wc", "old"] }),
    certificate("theirs", { accountId: "bakery", holderName: "Example Mall" }),
  ],
  certificateholders: [
    row("certificateholders", "saved", { name: "Sample City Building Department", email: "permits@example.test", address: address("2 Example Way") }),
  ],
} as unknown as Book;

assert.deepEqual(policiesInForce(book, "roofing", DAY).map(({ id }) => id), ["gl", "wc"], "Only issued policies in force today, liability first");
assert.deepEqual(chosenPolicies(book, ["old", "wc", "gl"]).map(({ id }) => id), ["gl", "old", "wc"], "An ended policy already on a draft is still shown on it");

// Holders this client used come first, once each with the latest details, then saved ones.
const choices = holderChoices(book, "roofing");
assert.deepEqual(choices.map(({ label, detail }) => [label, detail]), [
  ["Example Property, LLC", "Used before · 1 Sample Plaza · Albany, NY"],
  ["Sample City Building Department", "Saved holder · 2 Example Way"],
]);
assert.equal(choices[0].holder.holderEmail, "new@example.test");
assert.equal(choices[1].holder.holderId, "saved");

// Saving that holder, or two of its offices, puts the details on file in its place.
const plaza = (id: string, line2: string, email: string) =>
  row("certificateholders", id, { name: "Example Property LLC", email, address: { ...address("1 Sample Plaza", "Albany", "NY", "12207"), line2 } });
const withHolders = (...certificateholders: AmsRecord[]) => ({ ...book, certificateholders }) as Book;
const offices = withHolders(...(book.certificateholders ?? []), plaza("north", "Suite 2", "north@example.test"), plaza("south", "Suite 9", "south@example.test"));
assert.deepEqual(
  holderChoices(offices, "roofing").map(({ holder }) => [holder.holderId, holder.holderAddress.line2, holder.holderEmail]),
  [["north", "Suite 2", "north@example.test"], ["south", "Suite 9", "south@example.test"], ["saved", "", "permits@example.test"]],
  "A saved holder's corrected details can be chosen, not the ones used before",
);

// Another form is offered first once it is in use, or while only it fills itself in.
const plain = row("certificatetemplates", "plain", { ...form.data, mapping: undefined }) as Form;
const forms = (certificates: Certificate[], ...list: Form[]) =>
  usableForms({ ...book, certificates, certificatetemplates: list } as Book).map(({ id }) => id);
assert.deepEqual(forms([], form, plain), ["form", "plain"]);
assert.deepEqual(forms([certificate("used", { preparation: { templateId: "plain" } })], form, plain), ["plain", "form"]);
assert.deepEqual(forms([], form, { ...plain, data: { ...plain.data, revokedAt: "2026-12-01" } } as unknown as Form), ["form"], "A form out of use isn't offered");

/* ------------------------------------------------------------- filling one certificate */

const fresh = startDraft({ accountId: "roofing" }, book, DAY);
assert.deepEqual(fresh.policyIds, ["gl", "wc"], "Starts with the policies on their last certificate that are still in force");
assert.equal(fresh.templateId, "form");
assert.equal(draftProblem(fresh), "Enter who the certificate is for.");
assert.equal(draftProblem({ ...fresh, holderName: "x", policyIds: [] }), "Choose at least one policy to show.");
assert.deepEqual(startDraft({ accountId: "bakery" }, book, DAY).policyIds, ["bakery"], "The only policy is chosen");
const asked = startDraft({ accountId: "roofing", initial: { policyIds: ["old", "gl"], holderName: "Asked For LLC" } }, book, DAY);
assert.deepEqual([asked.policyIds, asked.holderName], [["gl"], "Asked For LLC"], "A request that names an ended policy starts without it");

const sources = (draft: CertificateDraft) => ({
  account: accounts[0].data as AmsRecord<"accounts">["data"],
  agency: "Harbor Example Agency",
  items: [],
  date: DAY,
  policies: chosenPolicies(book, draft.policyIds),
});
const draft: CertificateDraft = {
  ...fresh,
  holderName: "Example Tower LLC",
  holderAddress: address("9 Sample Street", "Troy", "NY", "12180"),
  marks: { wc: ["Additional insured"] },
  typed: { Signed: "Sam Example", Mailed: true },
};
const built = builtFields(draft, form.data, sources(draft));
assert.deepEqual(built.fields, {
  Date: "12/29/2026",
  Insured: "Example Roofing\n5 Sample Road\nAlbany, NY 12207",
  Holder: "Example Tower LLC\n9 Sample Street\nTroy, NY 12180",
  "P1 number": "DEMO-GL-1",
  "P1 limits": "Each occurrence: $1,000,000",
  "P1 ai": false,
  "P2 number": "DEMO-WC-1",
  "P2 limits": "Each occurrence: $1,000,000",
  "P2 ai": true,
  Signed: "Sam Example",
  Mailed: true,
}, "Records fill it, and a person's ticks stay with the policy they were made for");
assert.deepEqual([built.unprinted, built.unshown, built.typed], [[], [], ["Signed", "Mailed"]]);
assert.deepEqual(handFields(form.data).map(({ pdfKey }) => pdfKey), ["Signed", "Mailed"]);
assert.deepEqual(rowBoxes(form.data, 1).map(({ pdfKey }) => pdfKey), ["P2 ai"]);

// The holder is changed in one place, so the form can't name someone else than the record.
assert.deepEqual(
  openFields(form.data, 1).map(({ pdfKey }) => pdfKey),
  ["Date", "Insured", "P1 number", "P1 limits", "P2 number", "P2 limits", "P2 ai", "Signed", "Mailed"],
  "Everything else can be typed over, and a policy's own boxes are ticked beside it",
);
const other = builtFields({ ...draft, typed: { ...draft.typed, Holder: "Someone Else LLC" } }, form.data, sources(draft));
assert.deepEqual([other.fields.Holder, other.typed], [built.fields.Holder, ["Signed", "Mailed"]]);

// A saved holder prints as it is on file now. One taken off file stays as it was entered.
const permits = { ...draft, holderId: "saved", holderName: "Sample City Buildings", holderEmail: "old@example.test" };
assert.deepEqual(
  [currentHolder(permits, book), currentHolder(permits, withHolders()), currentHolder(permits, { ...book, certificateholders: undefined })].map((now) => [now.holderId, now.holderName, now.holderEmail]),
  [["saved", "Sample City Building Department", "permits@example.test"], [null, "Sample City Buildings", "old@example.test"], ["saved", "Sample City Buildings", "old@example.test"]],
);

// With one policy fewer, the tick moves up with its policy.
const alone = withPolicies(draft, form.data, ["wc"]);
const only = builtFields(alone, form.data, sources(alone)).fields;
assert.deepEqual([only["P1 number"], only["P1 ai"], only["P2 number"], only["P2 ai"]], ["DEMO-WC-1", true, "", false]);

// What was typed over a policy's box doesn't stay when the policies change. The rest does.
const typedOver = { ...draft, typed: { ...draft.typed, "P1 limits": "See attached", Insured: "Example Roofing, Inc." } };
assert.equal(builtFields(typedOver, form.data, sources(typedOver)).fields["P1 limits"], "See attached");
assert.deepEqual(withPolicies(typedOver, form.data, ["wc"]).typed, { Signed: "Sam Example", Mailed: true, Insured: "Example Roofing, Inc." });
assert.deepEqual(withoutOverrides(typedOver, form.data).typed, draft.typed, "Once the records change, they are read again");

// A form with room for one policy names the one it leaves out, unless a person typed it in.
const small = { ...form.data, fields: formFields.slice(0, 6), mapping: formMapping.slice(0, 6) };
const leftOut = (typed: CertificateDraft["typed"] = {}) =>
  builtFields({ ...draft, typed }, small, sources(draft)).unprinted.map(({ number }) => number);
assert.deepEqual([leftOut(), leftOut({ "P1 limits": "$1,000,000, and DEMO-WC-1 (statutory)" })], [["DEMO-WC-1"], []]);

/* ----------------------------------------------- a form whose fields are typed by hand */

// Names as designers give them, and two that say nothing. Nobody has matched any of them.
const byHand = {
  "F[0].P1[0].GeneralLiability_OccurrenceIndicator_A[0]": true,
  "F[0].P1[0].GeneralLiability_AdditionalInsuredCode_A[0]": "Y",
  "F[0].P1[0].GeneralLiability_SubrogationWaivedCode_A[0]": "Y",
  "F[0].P1[0].GeneralLiability_Code_A[0]": "Y",
  "ADDL INSD_2": "Y",
  "F[0].P1[0].GeneralLiability_EachOccurrence_LimitAmount_A[0]": "1,000,000",
  "F[0].P1[0].GeneralLiability_GeneralAggregate_LimitAmount_A[0]": "2,000,000 for the Example Tower job",
  "F[0].P1[0].GeneralLiability_OtherCoverage_LimitAmount_A[0]": "Waiver of subrogation where required by contract",
  "F[0].P1[0].NamedInsured_FullName_A[0]": "Example Roofing",
  "F[0].P1[0].Producer_ContactPerson_FullName_A[0]": "Sam Example",
  "F[0].P1[0].Certificate_Number_A[0]": "17",
  "F[0].P1[0].AuthorizedRepresentative_Signature_A[0]": "Sam Example",
  "F[0].P1[0].AuthorizedRepresentative_SignatureDate_A[0]": "12/29/2026",
  Text1: "Example Tower LLC, 9 Sample Street, Troy, NY 12180",
  Text4: "Loan 4455",
} as const;
type Name = keyof typeof byHand;
const names = Object.keys(byHand) as Name[];
const unmatched = {
  ...form.data,
  mapping: undefined,
  fields: names.map((name) => field(name, {
    ...(typeof byHand[name] === "boolean" && { type: "checkbox" }),
    // Only its label says what this one asks.
    ...(name.includes("GeneralLiability_Code") && { label: "Additional insured (Y or N)" }),
  })),
};
const typedIn = { ...draft, description: "Job 12 at the tower", marks: {}, typed: byHand as CertificateDraft["typed"] };
const short = (typed: object) => Object.keys(typed).map((name) => name.replace(/^.*\.|_A\[0\]$/g, ""));
assert.deepEqual(names.filter((_, index) => isSigner(unmatched.fields[index])).length, 1, "Only the name of the person signing, not the date");
const next = forAnotherHolder(typedIn, unmatched, ["Example Roofing"]);
assert.deepEqual(short(next.typed), [
  "GeneralLiability_OccurrenceIndicator", "GeneralLiability_EachOccurrence_LimitAmount", "NamedInsured_FullName", "Producer_ContactPerson_FullName",
  "AuthorizedRepresentative_Signature", "AuthorizedRepresentative_SignatureDate",
], "For the next holder, only what is true whoever holds it stays");
assert.deepEqual([next.policyIds, next.holderName, next.description, next.marks], [draft.policyIds, "", "", {}]);
assert.deepEqual(short(withPolicies(typedIn, unmatched, ["wc"]).typed), [
  "NamedInsured_FullName", "Producer_ContactPerson_FullName", "Certificate_Number",
  "AuthorizedRepresentative_Signature", "AuthorizedRepresentative_SignatureDate", "Text1", "Text4",
], "With other policies, what was typed about the first ones goes");

// What was entered but appears nowhere on the form is named before it is issued.
const shown = (draft: CertificateDraft) => {
  const { unshown, unprinted } = builtFields(draft, unmatched, sources(draft));
  return [unshown, unprinted.map(({ number }) => number)];
};
assert.deepEqual(shown(typedIn), [["description"], ["DEMO-GL-1", "DEMO-WC-1"]]);
assert.deepEqual(shown(next), [["holder"], ["DEMO-GL-1", "DEMO-WC-1"]]);
assert.deepEqual(shown({ ...typedIn, description: "", typed: { Text1: "example tower, llc", Text4: "DEMO-GL-1 and DEMO-WC-1" } }), [[], []]);

/* -------------------------------------------------------------- finishing a saved draft */

const all = builtFields(typedOver, form.data, sources(typedOver));
const saved = (more: object = {}, data: object = {}) => certificate("saved", {
  policyIds: ["gl", "wc"], holderName: draft.holderName, holderAddress: draft.holderAddress, status: "review",
  preparation: {
    templateId: "form", accountVersion: "v-roofing", policyVersions: [{ id: "gl", version: "v-gl" }, { id: "wc", version: "v-wc" }],
    fields: { ...all.fields, Date: "12/20/2026" }, typed: [...all.typed, "Date"], ...more,
  },
  ...data,
});
const reopened = (more?: object, on: Book = book) => {
  const { marks, typed, holderName, policyIds } = startDraft({ record: saved(more) }, on, DAY);
  return { marks, typed, holderName, policyIds };
};
const whole = {
  holderName: "Example Tower LLC",
  policyIds: ["gl", "wc"],
  marks: { wc: ["Additional insured"] },
  typed: { Insured: "Example Roofing, Inc.", "P1 limits": "See attached", Signed: "Sam Example", Mailed: true },
};
assert.deepEqual(reopened(), whole, "A draft opens as it was left, with the date read again");
const facts = { ...whole, typed: { Signed: "Sam Example", Mailed: true } };
assert.deepEqual(
  reopened({ policyVersions: [{ id: "gl", version: "older" }, { id: "wc", version: "v-wc" }] }),
  facts,
  "After a policy changes, what was typed over the old details is dropped",
);
assert.deepEqual(reopened({ accountVersion: "older" }), facts, "The same goes for the client's own details");
const moved = { ...book, accounts: [{ ...accounts[0], version: "newer", data: { ...accounts[0].data, address: address("8 New Example Road", "Troy", "NY", "12180") } }, accounts[1]] } as unknown as Book;
const after = startDraft({ record: saved({ typed: [] }) }, moved, DAY);
assert.deepEqual(after.typed, {}, "An old address on the draft is not taken for something a person typed");
assert.deepEqual(reopened({ typed: undefined }), facts, "A draft from before typed fields were listed keeps only what no record fills");
assert.deepEqual(reopened({ templateId: "another" }), { ...whole, marks: {}, typed: {} });
// A field we know lists the policies was filled from the records, though nobody matched it.
const listing = { ...form, id: "listing", data: { ...form.data, mapping: undefined, fields: [field("policies", { multiline: true }), field("Text9")] } };
assert.deepEqual(handFields(listing.data).map(({ pdfKey }) => pdfKey), ["Text9"]);
assert.deepEqual(
  reopened({ templateId: "listing", fields: { policies: "DEMO-GL-0 | Example Mutual", Text9: "Kept" }, typed: undefined }, { ...book, certificatetemplates: [listing] } as Book).typed,
  { Text9: "Kept" },
);

/* --------------------------------------------------------- a request from the client portal */

const ask = (holderAddress: string, details = "") =>
  requestedHolder([certificateRequestText({ holder: "Example Tower LLC", address: holderAddress, neededBy: "Jan 4, 2027" }), details].filter(Boolean).join("\n\n"));
assert.deepEqual(ask("1 Sample Plaza, Suite 2, Albany, NY 12207", "Please list us as additional insured.\n\nThank you."), {
  holderName: "Example Tower LLC",
  holderAddress: { ...address("1 Sample Plaza", "Albany", "NY", "12207"), line2: "Suite 2" },
}, "What a client writes to the agency is never put on the certificate by itself");
for (const [text, expected] of [
  ["1 Sample Plaza\nAlbany, NY 12207", address("1 Sample Plaza", "Albany", "NY", "12207")],
  ["1 Sample Plaza\r\nNew Example ny 12207-1234\r\nUSA", address("1 Sample Plaza", "New Example", "NY", "12207-1234")],
  ["somewhere downtown", address("somewhere downtown")],
] as const)
  assert.deepEqual(ask(text)?.holderAddress, expected, JSON.stringify(text));
assert.equal(requestedHolder("Please send me my policy."), undefined);
console.log("Making certificates: field names, holders, drafts and portal requests carry the right details.");
