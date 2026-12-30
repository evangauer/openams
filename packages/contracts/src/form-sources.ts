import { carrierKey } from "./carriers.js";
import type { AmsData } from "./index.js";
import { sameLine } from "./policy-identity.js";
import {
  AMS_INTEREST_TYPES,
  coverageLine,
  formDate,
  formNumber,
  itemAddress,
  itemFact,
  itemLine,
  itemName,
  type AmsCoverage,
  type AmsItem,
  type AmsItemKind,
  type AmsPolicyInterest,
  type RequestedContents,
} from "./policy-contents.js";

/*
 * What an agency can map a form's fields to. One list feeds application forms and
 * certificates, so a vehicle or a limit recorded once fills both. A value is what the
 * records say. When they don't settle on one, the field stays blank for a person.
 */

export interface FormSource {
  key: string;
  group: string;
  /** Which of several: "2" for the second vehicle, "B" for the second insurer. */
  item?: string;
  label: string;
}
type Policy = AmsData<"policies">;
/** What fills the forms: the contents, and the items they list in the same order. */
export interface FormContents {
  contents: RequestedContents;
  items: AmsItem[];
}

/** Most forms print the dollar sign beside the box. */
const amount = (value: string) => value.replace(/\$\s*/g, "").trim();
/** The one value several entries agree on. */
const agreed = (values: string[]) => {
  const distinct = [...new Set(values.filter(Boolean))];
  return distinct.length === 1 ? distinct[0] : "";
};
const nameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const appliesTo = (row: { exposureIds?: string[] }, item: AmsItem) =>
  !row.exposureIds || row.exposureIds.includes(item.id);

/* ------------------------------------------------------------ coverages by line */

interface SectionCoverage {
  key: string;
  label: string;
  /** Names this coverage goes by. */
  names: readonly string[];
  take?: "deductible" | "first" | "second" | "either";
}
interface Section {
  key: string;
  label: string;
  /** Policies in one of these lines are this section. */
  lines: readonly string[];
  /** These can include it, when they list one of its coverages. */
  within?: readonly string[];
  coverages: readonly SectionCoverage[];
}
const names = {
  bodily: ["Bodily injury liability", "Bodily injury", "BI"],
  damage: ["Property damage liability", "Property damage", "PD"],
  motorist: [
    "Uninsured / underinsured motorist",
    "Uninsured and underinsured motorist",
    "Uninsured motorist",
    "Supplementary uninsured / underinsured (SUM)",
    "UM",
    "UM/UIM",
  ],
  medical: ["Medical payments", "Medical expense", "Medical payments to others"],
  comprehensive: ["Comprehensive", "Other than collision", "OTC"],
  collision: ["Collision"],
  personalProperty: ["Personal property", "Contents"],
};
const SECTIONS: readonly Section[] = [
  {
    key: "gl",
    label: "General liability",
    lines: ["General liability"],
    within: ["Business owners", "Commercial package"],
    coverages: [
      {
        key: "occurrence",
        label: "Each occurrence",
        names: ["Each occurrence", "Occurrence", "Liability each occurrence"],
      },
      {
        key: "premises",
        label: "Damage to rented premises",
        names: [
          "Damage to rented premises",
          "Damage to premises rented to you",
          "Fire damage",
          "Fire legal liability",
        ],
      },
      { key: "medical", label: "Medical expense", names: names.medical },
      {
        key: "personal",
        label: "Personal and advertising injury",
        names: ["Personal and advertising injury", "Personal & adv injury"],
      },
      {
        key: "aggregate",
        label: "General aggregate",
        names: ["General aggregate", "Aggregate"],
      },
      {
        key: "products",
        label: "Products / completed operations aggregate",
        names: [
          "Products / completed operations aggregate",
          "Products / completed operations",
          "Products and completed operations aggregate",
          "Products and completed operations",
          "Products aggregate",
        ],
      },
    ],
  },
  {
    key: "auto",
    label: "Auto",
    lines: [
      "Commercial auto",
      "Personal auto",
      "Motorcycle",
      "Recreational vehicle",
    ],
    coverages: [
      {
        key: "combined",
        label: "Combined single limit",
        names: ["Combined single limit", "CSL", "Liability", "Auto liability"],
      },
      {
        key: "bodilyPerson",
        label: "Bodily injury, per person",
        names: names.bodily,
        take: "first",
      },
      {
        key: "bodilyAccident",
        label: "Bodily injury, per accident",
        names: names.bodily,
        take: "second",
      },
      { key: "bodily", label: "Bodily injury, as written", names: names.bodily },
      { key: "damage", label: "Property damage", names: names.damage },
      { key: "medical", label: "Medical payments", names: names.medical },
      {
        key: "motorist",
        label: "Uninsured / underinsured motorist",
        names: names.motorist,
      },
      {
        key: "comprehensive",
        label: "Comprehensive deductible",
        names: names.comprehensive,
        take: "deductible",
      },
      {
        key: "collision",
        label: "Collision deductible",
        names: names.collision,
        take: "deductible",
      },
    ],
  },
  {
    key: "umbrella",
    label: "Umbrella or excess",
    lines: ["Commercial umbrella", "Excess liability", "Personal umbrella"],
    coverages: [
      {
        key: "occurrence",
        label: "Each occurrence",
        names: ["Each occurrence", "Occurrence"],
      },
      {
        key: "aggregate",
        label: "Aggregate",
        names: ["Aggregate", "General aggregate"],
      },
      {
        key: "retention",
        label: "Deductible or retention",
        names: [
          "Retained limit",
          "Retention",
          "Self-insured retention",
          "Deductible",
        ],
        take: "either",
      },
    ],
  },
  {
    key: "wc",
    label: "Workers compensation",
    lines: ["Workers compensation"],
    coverages: [
      {
        key: "accident",
        label: "Employers liability, each accident",
        names: [
          "Employers liability, each accident",
          "Each accident",
          "E.L. each accident",
        ],
      },
      {
        key: "employee",
        label: "Employers liability, disease each employee",
        names: [
          "Employers liability, disease each employee",
          "Disease each employee",
          "E.L. disease each employee",
        ],
      },
      {
        key: "policy",
        label: "Employers liability, disease policy limit",
        names: [
          "Employers liability, disease policy limit",
          "Disease policy limit",
          "E.L. disease policy limit",
        ],
      },
    ],
  },
  {
    key: "property",
    label: "Commercial property",
    lines: ["Commercial property", "Builders risk"],
    within: ["Business owners", "Commercial package"],
    coverages: [
      {
        key: "building",
        label: "Building",
        names: ["Building", "Completed value"],
      },
      {
        key: "buildingDeductible",
        label: "Building deductible",
        names: ["Building", "Completed value"],
        take: "deductible",
      },
      {
        key: "contents",
        label: "Business personal property",
        names: ["Business personal property", "BPP", "Contents"],
      },
      {
        key: "income",
        label: "Business income",
        names: [
          "Business income",
          "Business income and extra expense",
          "Business interruption",
        ],
      },
    ],
  },
  {
    key: "home",
    label: "Home or dwelling",
    lines: [
      "Homeowners",
      "Condo",
      "Renters",
      "Dwelling fire",
      "Mobile home",
      "Flood",
    ],
    coverages: [
      {
        key: "dwelling",
        label: "Dwelling",
        names: ["Dwelling", "Building", "Unit improvements"],
      },
      {
        key: "deductible",
        label: "Dwelling deductible",
        names: ["Dwelling", "Building", "Unit improvements"],
        take: "deductible",
      },
      {
        key: "structures",
        label: "Other structures",
        names: ["Other structures"],
      },
      {
        key: "contents",
        label: "Personal property",
        names: names.personalProperty,
      },
      {
        key: "use",
        label: "Loss of use",
        names: ["Loss of use", "Fair rental value", "Additional living expense"],
      },
      {
        key: "liability",
        label: "Personal liability",
        names: ["Personal liability", "Premises liability"],
      },
      {
        key: "medical",
        label: "Medical payments",
        names: names.medical,
      },
    ],
  },
];
const matching = (coverages: AmsCoverage[], known: readonly string[]) => {
  const keys = known.map(nameKey);
  return coverages.filter((row) => keys.includes(nameKey(row.name)));
};
function coverageValue(coverages: AmsCoverage[], source: SectionCoverage) {
  const rows = matching(coverages, source.names);
  const limit = amount(agreed(rows.map((row) => row.limit)));
  const deductible = amount(agreed(rows.map((row) => row.deductible)));
  if (source.take === "deductible") return deductible;
  if (source.take === "either") return limit || deductible;
  if (!source.take) return limit;
  const parts = limit.split("/").map((part) => part.trim());
  return parts.length === 2 ? parts[source.take === "first" ? 0 : 1] : "";
}
/** All coverages on one line each, saying which item when it isn't the whole policy. */
function coverageList({ contents, items }: FormContents) {
  return contents.coverages
    .map((row) => {
      const on = row.exposureIds
        ? items.filter((item) => row.exposureIds!.includes(item.id))
        : [];
      return on.length && on.length < items.length
        ? `${coverageLine(row)} (${on.map(itemName).join("; ")})`
        : coverageLine(row);
    })
    .join("\n");
}

/* ------------------------------------------- vehicles, people, property, interests */

type Fact = readonly [
  key: string,
  label: string,
  value: (item: AmsItem, on: FormContents) => string,
];
const fact = (
  key: string,
  label: string,
  write: (value: string) => string = (value) => value,
): Fact => [key, label, (item) => write(itemFact(item, key))];
const itemDeductible =
  (known: readonly string[]) => (item: AmsItem, on: FormContents) => {
    const rows = matching(on.contents.coverages, known);
    const own = rows.filter((row) => row.exposureIds?.includes(item.id));
    return amount(
      agreed(
        (own.length ? own : rows.filter((row) => !row.exposureIds)).map(
          (row) => row.deductible,
        ),
      ),
    );
  };
type Address = AmsItem["data"]["address"];
/** The last line of an address: "Albany, NY 12207". */
const cityLine = ({ city, state, postalCode }: Address) =>
  [city, [state, postalCode].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
const block = (name: string, address: Address) =>
  [name, address.line1, address.line2, cityLine(address)]
    .filter(Boolean)
    .join("\n");
/** The parts of an address, for forms with a box for each. */
const PARTS: readonly (readonly [
  key: string,
  label: string,
  value: (address: Address) => string,
])[] = [
  ["line1", "Street", (address) => address.line1],
  ["line2", "Suite or unit", (address) => address.line2],
  ["city", "City", (address) => address.city],
  ["state", "State", (address) => address.state],
  ["postalCode", "Postal code", (address) => address.postalCode],
  ["cityLine", "City, state and postal code", cityLine],
];
/** A name and address: together, apart, and each part of the address. */
const party = (
  prefix: string,
  group: string,
  [both, name, address]: readonly [both: string, name: string, address: string],
): FormSource[] => [
  { key: both, group, label: "Name and address" },
  { key: name, group, label: "Name" },
  { key: address, group, label: "Address" },
  ...PARTS.map(([part, label]) => ({ key: `${prefix}.${part}`, group, label })),
];
const partValues = (prefix: string, address: Address) =>
  Object.fromEntries(
    PARTS.map(([part, , value]) => [`${prefix}.${part}`, value(address)]),
  );
/** Lenders and owners. An additional insured has no claim on the item itself. */
const lender = (item: AmsItem, { contents }: FormContents) =>
  contents.interests
    .filter(
      (row) =>
        ["lienholder", "loss_payee", "mortgagee", "lessor"].includes(row.type) &&
        appliesTo(row, item),
    )
    .map((row) => row.name)
    .join("; ");
const place = (key: "line1" | "city" | "state" | "postalCode", label: string) =>
  [key, label, (item: AmsItem) => item.data.address[key]] as const;

interface ItemSection {
  key: string;
  group: string;
  many: string;
  kinds: readonly AmsItemKind[];
  /** How many a form can list one by one. */
  room: number;
  facts: readonly Fact[];
}
const ITEMS: readonly ItemSection[] = [
  {
    key: "vehicle",
    group: "Vehicle",
    many: "vehicles",
    kinds: ["vehicle"],
    room: 8,
    facts: [
      ["description", "Year, make and model", itemName],
      fact("year", "Model year"),
      fact("make", "Make"),
      fact("model", "Model"),
      fact("vin", "VIN"),
      fact("use", "Use"),
      fact("radiusMiles", "Operating radius (miles)", formNumber),
      fact("vehicleValue", "Value", formNumber),
      ["address", "Garaging address", itemAddress],
      [
        "comprehensive",
        "Comprehensive deductible",
        itemDeductible(names.comprehensive),
      ],
      ["collision", "Collision deductible", itemDeductible(names.collision)],
      ["interest", "Lienholder, loss payee or lessor", lender],
    ],
  },
  {
    key: "driver",
    group: "Driver",
    many: "drivers",
    kinds: ["driver"],
    room: 8,
    facts: [
      ["name", "Name", itemName],
      fact("dateOfBirth", "Date of birth", formDate),
      fact("licenseState", "License state"),
      fact("licenseNumber", "License number"),
      fact("hireDate", "Hire date", formDate),
      fact("yearsExperience", "Years of experience"),
    ],
  },
  {
    key: "property",
    group: "Property",
    many: "properties",
    kinds: ["building", "location"],
    room: 4,
    facts: [
      ["name", "Description", itemName],
      ["address", "Full address", itemAddress],
      place("line1", "Street"),
      place("city", "City"),
      place("state", "State"),
      place("postalCode", "Postal code"),
      fact("occupancy", "Occupancy or operations"),
      fact("construction", "Construction"),
      fact("yearBuilt", "Year built"),
      fact("squareFeet", "Square feet", formNumber),
      fact("roofYear", "Roof update year"),
      fact("sprinklered", "Sprinklered", (value) =>
        value === "true" ? "Yes" : value === "false" ? "No" : value,
      ),
      fact("buildingValue", "Building value", formNumber),
      ["interest", "Mortgagee or loss payee", lender],
    ],
  },
  {
    key: "equipment",
    group: "Equipment",
    many: "pieces of equipment",
    kinds: ["equipment"],
    room: 6,
    facts: [
      ["description", "Description", itemName],
      fact("serialNumber", "Serial number"),
      fact("equipmentValue", "Value", formNumber),
      ["interest", "Lienholder, loss payee or lessor", lender],
    ],
  },
  {
    key: "payroll",
    group: "Payroll class",
    many: "payroll classes",
    kinds: ["payroll"],
    room: 6,
    facts: [
      fact("state", "State"),
      fact("classCode", "Class code"),
      fact("classification", "Classification"),
      fact("annualPayroll", "Annual payroll", formNumber),
      fact("employees", "Employees", formNumber),
    ],
  },
];
const INTEREST_ROOM = 4;
const interestFacts: readonly (readonly [
  key: string,
  label: string,
  value: (row: AmsPolicyInterest, items: AmsItem[]) => string,
])[] = [
  ["type", "Type", (row) => AMS_INTEREST_TYPES[row.type]],
  ["name", "Name", (row) => row.name],
  ["block", "Name and address", (row) => block(row.name, row.address)],
  ["address", "Address", (row) => block("", row.address)],
  ["reference", "Loan, lease or contract number", (row) => row.reference],
  [
    "items",
    "What it is for",
    (row, items) =>
      row.exposureIds
        ? items
            .filter((item) => row.exposureIds!.includes(item.id))
            .map(itemLine)
            .join("; ")
        : "",
  ],
];
/** An interest in one line: who, where, their number and what it is for. */
export function interestLine(row: AmsPolicyInterest, items: AmsItem[]) {
  const on = items.filter((item) => row.exposureIds?.includes(item.id));
  return [
    row.name,
    block("", row.address).replace(/\n/g, ", "),
    row.reference && `loan or contract ${row.reference}`,
    on.length && `for ${on.map(itemName).join(" and ")}`,
  ]
    .filter(Boolean)
    .join(", ");
}
const ofKind = (items: AmsItem[], section: ItemSection) =>
  items.filter((item) => section.kinds.includes(item.data.kind));
/** The items a policy or request lists, in its order, without any that were archived. */
export const listedItems = <T extends AmsItem>(
  exposureIds: readonly string[],
  items: readonly T[],
) =>
  exposureIds.flatMap((id) => {
    const item = items.find((candidate) => candidate.id === id);
    return item ? [item] : [];
  });

function itemSources(only?: readonly string[]): FormSource[] {
  const sections = ITEMS.filter(({ key }) => !only || only.includes(key));
  const each = (
    key: string,
    group: string,
    room: number,
    facts: readonly (readonly [string, string, unknown])[],
  ) =>
    Array.from({ length: room }, (_, index) =>
      facts.map(([name, label]) => ({
        key: `${key}.${index + 1}.${name}`,
        group,
        item: String(index + 1),
        label,
      })),
    ).flat();
  return [
    ...sections.flatMap((section) => [
      ...each(section.key, section.group, section.room, section.facts),
      {
        key: `${section.key}.all`,
        group: section.group,
        item: "All",
        label: "One line each",
      },
    ]),
    ...each("interest", "Interest", INTEREST_ROOM, interestFacts),
    {
      key: "interest.all",
      group: "Interest",
      item: "All",
      label: "One line each",
    },
  ];
}
function itemValues(on: FormContents) {
  const values: Record<string, string> = {};
  for (const section of ITEMS) {
    const items = ofKind(on.items, section);
    for (const [index, item] of items.slice(0, section.room).entries())
      for (const [key, , value] of section.facts)
        values[`${section.key}.${index + 1}.${key}`] = value(item, on);
    values[`${section.key}.all`] = items.map(itemLine).join("\n");
  }
  const { interests } = on.contents;
  for (const [index, row] of interests.slice(0, INTEREST_ROOM).entries())
    for (const [key, , value] of interestFacts)
      values[`interest.${index + 1}.${key}`] = value(row, on.items);
  values["interest.all"] = interests
    .map(
      (row) => `${AMS_INTEREST_TYPES[row.type]}: ${interestLine(row, on.items)}`,
    )
    .join("\n");
  return values;
}
const coverageSources = (section: Section): FormSource[] =>
  section.coverages.map(({ key, label }) => ({
    key: `${section.key}.${key}`,
    group: section.label,
    label,
  }));

/**
 * Items a form's mapping has no room for. A form that lists four vehicles must not
 * read as if there were only four.
 */
export function unlistedItems(sources: Iterable<string>, on: FormContents) {
  const used = new Set(sources);
  const rows = [
    ...ITEMS.map((section) => ({
      ...section,
      listed: ofKind(on.items, section).length,
    })),
    {
      key: "interest",
      many: "interests",
      room: INTEREST_ROOM,
      listed: on.contents.interests.length,
    },
  ];
  return rows.flatMap(({ key, many, room, listed }) => {
    if (used.has(`${key}.all`)) return [];
    const places = Array.from({ length: room }, (_, i) => i + 1).filter(
      (number) =>
        [...used].some((source) => source.startsWith(`${key}.${number}.`)),
    ).length;
    return places && listed > places ? [{ many, places, listed }] : [];
  });
}

/* ------------------------------------------------------------------ applications */

/** The application sources beyond the account's own details. */
export const requestSources: readonly FormSource[] = [
  {
    key: "coverage.all",
    group: "Request",
    label: "All coverages and limits, one line each",
  },
  ...SECTIONS.flatMap(coverageSources),
  ...itemSources(),
];
/** What a request to a carrier says about its coverages, items and interests. */
export function requestValues(line: string, on: FormContents) {
  const values: Record<string, string> = {
    "coverage.all": coverageList(on),
    ...itemValues(on),
  };
  for (const section of SECTIONS)
    if (
      [...section.lines, ...(section.within ?? [])].some((name) =>
        sameLine(name, line),
      )
    )
      for (const coverage of section.coverages)
        values[`${section.key}.${coverage.key}`] = coverageValue(
          on.contents.coverages,
          coverage,
        );
  return values;
}

/* ------------------------------------------------------------------ certificates */

const LETTERS = ["A", "B", "C", "D", "E", "F"];
/** Rows on a form that take any policy, in the order they are listed. */
const POLICY_ROOM = 6;
const policyFacts: readonly (readonly [
  key: string,
  label: string,
  value: (policy: Policy, letter: string) => string,
])[] = [
  ["letter", "Insurer letter", (_policy, letter) => letter],
  ["number", "Policy number", (policy) => policy.number],
  ["effective", "Effective date", (policy) => formDate(policy.effectiveDate)],
  ["expires", "Expiration date", (policy) => formDate(policy.expirationDate)],
];
/** Everything about one policy, for a place that takes any line. */
const wholePolicy = (key: string, group: string, item?: string): FormSource[] =>
  (
    [
      ["line", "Line of business"],
      ["carrier", "Insurer"],
      ["naic", "Insurer’s NAIC number"],
      ...policyFacts,
      ["coverages", "Coverages and limits, one line each"],
    ] as const
  ).map(([name, label]) => ({
    key: `${key}.${name}`,
    group,
    ...(item && { item }),
    label,
  }));
const OTHER = { key: "other", label: "Another policy" };
const HOLDER = "cert.holder";
export const certificateSources: readonly FormSource[] = [
  { key: "cert.date", group: "Certificate", label: "Date" },
  {
    key: "cert.description",
    group: "Certificate",
    label: "Description of operations",
  },
  ...party(HOLDER, "Holder", [HOLDER, "cert.holderName", "cert.holderAddress"]),
  { key: "cert.holderEmail", group: "Holder", label: "Email" },
  // "agency" has always been the name alone.
  ...party("agency", "Agency", ["agency.block", "agency", "agency.address"]),
  { key: "agencyPhone", group: "Agency", label: "Phone" },
  { key: "agencyEmail", group: "Agency", label: "Email" },
  ...party("insured", "Insured", ["insured", "insured.name", "insured.address"]),
  { key: "insured.dba", group: "Insured", label: "Trade name" },
  { key: "insured.phone", group: "Insured", label: "Phone" },
  { key: "insured.email", group: "Insured", label: "Email" },
  ...Array.from({ length: POLICY_ROOM }, (_, index) => String(index + 1)).flatMap(
    (item) => wholePolicy(`policy.${item}`, "Policy", item),
  ),
  ...LETTERS.flatMap((item) => [
    { key: `insurer.${item}.name`, group: "Insurer", item, label: "Name" },
    { key: `insurer.${item}.naic`, group: "Insurer", item, label: "NAIC number" },
  ]),
  ...SECTIONS.flatMap((section) => [
    ...policyFacts.map(([key, label]) => ({
      key: `${section.key}.${key}`,
      group: section.label,
      label,
    })),
    ...coverageSources(section),
  ]),
  ...wholePolicy(OTHER.key, OTHER.label),
  ...itemSources(["vehicle", "property", "equipment"]),
];
const certificateKeys = new Set([
  "manual",
  ...certificateSources.map(({ key }) => key),
]);
export const isCertificateSource = (key: string) => certificateKeys.has(key);

/** Policies as certificates list them: liability first, then the rest as given. */
export const certificateOrder = <T extends { line: string }>(
  policies: readonly T[],
) => {
  const place = ({ line }: T) => {
    const at = SECTIONS.findIndex(({ lines }) =>
      lines.some((name) => sameLine(name, line)),
    );
    return at < 0 ? SECTIONS.length : at;
  };
  return [...policies].sort((a, b) => place(a) - place(b));
};
/** What the holder's boxes say. A copy for someone else changes only these. */
export const holderValues = ({
  holderName,
  holderAddress,
  holderEmail,
}: Pick<
  AmsData<"certificates">,
  "holderName" | "holderAddress" | "holderEmail"
>): Record<string, string> => ({
  [HOLDER]: block(holderName, holderAddress),
  "cert.holderName": holderName,
  "cert.holderAddress": block("", holderAddress),
  "cert.holderEmail": holderEmail,
  ...partValues(HOLDER, holderAddress),
});
/** The policy a section of the form is about, unless more than one could be. */
function sectionPolicy(section: Section, policies: Policy[]) {
  const inLine = (lines: readonly string[] = []) =>
    policies.filter((policy) =>
      lines.some((line) => sameLine(line, policy.line)),
    );
  const own = inLine(section.lines);
  const found = own.length
    ? own
    : inLine(section.within).filter((policy) =>
        section.coverages.some(
          ({ names: known }) => matching(policy.coverages, known).length,
        ),
      );
  return { found, policy: found.length === 1 ? found[0] : undefined };
}
/** What the records say for each certificate source. A person checks every field. */
export function certificateValues({
  certificate,
  account,
  workspace,
  agency,
  policies,
  items,
  date,
}: {
  certificate: AmsData<"certificates">;
  account: AmsData<"accounts">;
  workspace?: AmsData<"workspace">;
  agency: string;
  policies: Policy[];
  /** The account's exposures. */
  items: AmsItem[];
  /** Today in the agency's calendar. */
  date: string;
}) {
  const insured = account.legalName || account.name;
  const office = workspace?.name || agency;
  const values: Record<string, string> = {
    "cert.date": formDate(date),
    "cert.description": certificate.description,
    ...holderValues(certificate),
    agency: office,
    "agency.block": office,
    agencyPhone: workspace?.phone || "",
    agencyEmail: workspace?.email || "",
    ...(workspace?.address && {
      "agency.block": block(office, workspace.address),
      "agency.address": block("", workspace.address),
      ...partValues("agency", workspace.address),
    }),
    insured: block(insured, account.address),
    "insured.name": insured,
    "insured.address": block("", account.address),
    ...partValues("insured", account.address),
    "insured.dba": account.dba,
    "insured.phone": account.phone,
    "insured.email": account.email,
  };
  const carriers = [
    ...new Map(
      policies.map((policy) => [carrierKey(policy.carrier), policy.carrier]),
    ),
  ];
  for (const [index, [key, name]] of carriers.slice(0, LETTERS.length).entries()) {
    values[`insurer.${LETTERS[index]}.name`] = name;
    values[`insurer.${LETTERS[index]}.naic`] = agreed(
      policies
        .filter((policy) => carrierKey(policy.carrier) === key)
        .map((policy) => policy.carrierNaic),
    );
  }
  const describe = (section: string, policy: Policy) => {
    const letter =
      LETTERS[
        carriers.findIndex(([key]) => key === carrierKey(policy.carrier))
      ] ?? "";
    for (const [key, , value] of policyFacts)
      values[`${section}.${key}`] = value(policy, letter);
  };
  /** Where each policy's own facts went. */
  const places = new Map<Policy, string[]>(
    policies.map((policy) => [policy, []]),
  );
  const placed = new Set<Policy>();
  for (const section of SECTIONS) {
    const { found, policy } = sectionPolicy(section, policies);
    for (const one of found) placed.add(one);
    if (!policy) continue;
    places.get(policy)!.push(section.key);
    describe(section.key, policy);
    for (const coverage of section.coverages)
      values[`${section.key}.${coverage.key}`] = coverageValue(
        policy.coverages,
        coverage,
      );
  }
  const contents: RequestedContents = {
    coverages: policies.flatMap((policy) => policy.coverages),
    exposureIds: [...new Set(policies.flatMap((policy) => policy.exposureIds))],
    interests: policies.flatMap((policy) => policy.interests ?? []),
  };
  const on = { contents, items: listedItems(contents.exposureIds, items) };
  const describeAll = (place: string, policy: Policy) => {
    places.get(policy)!.push(place);
    describe(place, policy);
    values[`${place}.line`] = policy.line;
    values[`${place}.carrier`] = policy.carrier;
    values[`${place}.naic`] = policy.carrierNaic;
    values[`${place}.coverages`] = coverageList({
      contents: { ...contents, coverages: policy.coverages },
      items: listedItems(policy.exposureIds, items),
    });
  };
  for (const [index, policy] of policies.slice(0, POLICY_ROOM).entries())
    describeAll(`policy.${index + 1}`, policy);
  const others = policies.filter((policy) => !placed.has(policy));
  if (others.length === 1) describeAll(OTHER.key, others[0]);
  return { values: { ...itemValues(on), ...values }, on, places };
}
/**
 * Chosen policies whose number the form has no place for. A form that prints policy
 * numbers must not read as if the others were on it.
 */
export function unprintedPolicies<T>(
  sources: Iterable<string>,
  places: ReadonlyMap<T, readonly string[]>,
) {
  const used = new Set(sources);
  const rows = [
    ...SECTIONS.map(({ key }) => key),
    OTHER.key,
    ...Array.from({ length: POLICY_ROOM }, (_, index) => `policy.${index + 1}`),
  ];
  if (!rows.some((key) => used.has(`${key}.number`))) return [];
  return [...places].flatMap(([policy, where]) =>
    where.some((key) => used.has(`${key}.number`)) ? [] : [policy],
  );
}

/** A fact as a PDF field can hold it: one line, unless the field takes several. */
export function fieldText(value: string, multiline?: boolean) {
  if (multiline) return value;
  const lines = value
    .split(/[\r\n]/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines
    .map((line, index) =>
      index === lines.length - 1 || /[.,;:]/.test(line.slice(-1))
        ? line
        : `${line},`,
    )
    .join(" ");
}

/** "Vehicle 2 · VIN": a source as people read it. */
export const sourceName = ({ group, item, label }: FormSource) =>
  `${item === "All" ? `${group}, all` : item ? `${group} ${item}` : group} · ${label}`;
