import type { AmsData, AmsRecord } from "./index.js";
import { lineKey } from "./policy-identity.js";

/*
 * What a policy covers: its coverages, the vehicles, people and property on it, who
 * else has an interest in them, and its forms. The items are the account's own
 * `exposures` records, so a vehicle is entered once and every term, certificate and
 * application that lists it reads the same record.
 */

type Policy = AmsData<"policies">;
export type AmsCoverage = Policy["coverages"][number];
export type AmsPolicyInterest = NonNullable<Policy["interests"]>[number];
export type AmsPolicyForm = NonNullable<Policy["forms"]>[number];
export type AmsItemKind = AmsData<"exposures">["kind"];
export type AmsItem = Pick<AmsRecord<"exposures">, "id" | "data">;
/** What an opportunity asks a carrier to cover. */
export type RequestedContents = Pick<Policy, "coverages" | "exposureIds"> & {
  interests: AmsPolicyInterest[];
};
type Contents = Pick<Policy, "coverages" | "exposureIds"> & {
  interests?: AmsPolicyInterest[];
};
type Applies = { exposureIds?: string[] };

/** Who besides the insured has an interest in a policy or something on it. */
export const AMS_INTEREST_TYPES = {
  lienholder: "Lienholder",
  loss_payee: "Loss payee",
  mortgagee: "Mortgagee",
  additional_insured: "Additional insured",
  lessor: "Lessor",
  other: "Other interest",
} as const;
export type AmsInterestType = keyof typeof AMS_INTEREST_TYPES;

/** What is wrong with how the parts refer to each other, or "". */
export function contentsProblem(contents: {
  coverages: Applies[];
  exposureIds: string[];
  interests?: (Applies & { id: string })[];
}) {
  const listed = new Set(contents.exposureIds);
  const interests = contents.interests ?? [];
  const stray = (row: Applies) =>
    row.exposureIds?.some((id) => !listed.has(id));
  if (contents.coverages.some(stray))
    return "A coverage names an item that is not on this policy. Add the item, or change what the coverage applies to.";
  if (interests.some(stray))
    return "An interest names an item that is not on this policy. Add the item, or change what the interest applies to.";
  if (new Set(interests.map((row) => row.id)).size !== interests.length)
    return "Record each interest once.";
  return "";
}

/**
 * The contents once some items are gone. A coverage or interest that applied only to
 * them goes too: without its items it would read as applying to the whole policy.
 */
export function withoutItems<T extends Contents>(
  contents: T,
  gone: ReadonlySet<string>,
): T {
  const keep = <R extends Applies>(rows: R[]) =>
    rows.flatMap((row) => {
      if (!row.exposureIds?.some((id) => gone.has(id))) return [row];
      const exposureIds = row.exposureIds.filter((id) => !gone.has(id));
      return exposureIds.length ? [{ ...row, exposureIds }] : [];
    });
  return {
    ...contents,
    coverages: keep(contents.coverages),
    exposureIds: contents.exposureIds.filter((id) => !gone.has(id)),
    ...(contents.interests && { interests: keep(contents.interests) }),
  };
}

/** The same contents with each item swapped for its counterpart. */
export function withItems<T extends Contents>(
  contents: T,
  counterpart: ReadonlyMap<string, string>,
): T {
  const swap = (ids: string[]) => ids.map((id) => counterpart.get(id) ?? id);
  const rows = <R extends Applies>(list: R[]) =>
    list.map((row) =>
      row.exposureIds ? { ...row, exposureIds: swap(row.exposureIds) } : row,
    );
  return {
    ...contents,
    coverages: rows(contents.coverages),
    exposureIds: swap(contents.exposureIds),
    ...(contents.interests && { interests: rows(contents.interests) }),
  };
}

/** Coverages for another term: what the carrier charged for each belongs to this one. */
export const unpricedCoverages = (coverages: AmsCoverage[]) =>
  coverages.map(({ premiumCents: _premium, ...coverage }) => coverage);

/** What a policy covers, as the starting point for a request to a carrier. */
export const contentsOf = (policy: Contents): RequestedContents => ({
  coverages: unpricedCoverages(policy.coverages),
  exposureIds: policy.exposureIds,
  interests: policy.interests ?? [],
});

const isEmpty = (contents: Contents) =>
  !contents.coverages.length &&
  !contents.exposureIds.length &&
  !contents.interests?.length;

/**
 * What an opportunity asks for. Until someone changes it, a renewal asks for what the
 * expiring policy covers.
 */
export function requestedContents(
  deal: Pick<AmsData<"opportunities">, "preparation" | "renewal">,
  expiring?: Policy | null,
): RequestedContents {
  const own = deal.preparation?.contents;
  if (own) return own;
  return deal.renewal && expiring && !isEmpty(expiring)
    ? contentsOf(expiring)
    : { coverages: [], exposureIds: [], interests: [] };
}

export interface ItemFactField {
  key: string;
  label: string;
  type?: "number" | "date" | "boolean";
}
/** The facts asked for about each kind of item. Any others are kept under their name. */
export const ITEM_FACTS: Record<AmsItemKind, readonly ItemFactField[]> = {
  location: [
    { key: "occupancy", label: "Occupancy / operations" },
    { key: "squareFeet", label: "Occupied square feet", type: "number" },
    { key: "employees", label: "Employees at location", type: "number" },
    { key: "annualRevenue", label: "Annual revenue ($)", type: "number" },
  ],
  building: [
    { key: "construction", label: "Construction" },
    { key: "yearBuilt", label: "Year built", type: "number" },
    { key: "squareFeet", label: "Building square feet", type: "number" },
    { key: "buildingValue", label: "Building value ($)", type: "number" },
    { key: "roofYear", label: "Roof update year", type: "number" },
    { key: "sprinklered", label: "Sprinklered", type: "boolean" },
  ],
  vehicle: [
    { key: "vin", label: "VIN" },
    { key: "year", label: "Model year", type: "number" },
    { key: "make", label: "Make" },
    { key: "model", label: "Model" },
    { key: "use", label: "Vehicle use" },
    { key: "radiusMiles", label: "Operating radius (miles)", type: "number" },
    { key: "vehicleValue", label: "Vehicle value ($)", type: "number" },
  ],
  driver: [
    { key: "dateOfBirth", label: "Date of birth", type: "date" },
    { key: "licenseState", label: "License state" },
    { key: "licenseNumber", label: "License number" },
    { key: "hireDate", label: "Hire date", type: "date" },
    { key: "yearsExperience", label: "Years of experience", type: "number" },
  ],
  payroll: [
    { key: "state", label: "State" },
    { key: "classCode", label: "Class code" },
    { key: "classification", label: "Classification description" },
    { key: "annualPayroll", label: "Annual payroll ($)", type: "number" },
    { key: "employees", label: "Employees", type: "number" },
  ],
  equipment: [
    { key: "serialNumber", label: "Serial number" },
    { key: "year", label: "Year", type: "number" },
    { key: "make", label: "Make" },
    { key: "model", label: "Model" },
    { key: "equipmentValue", label: "Equipment value ($)", type: "number" },
  ],
  operations: [
    { key: "operations", label: "Business operations" },
    { key: "annualRevenue", label: "Annual revenue ($)", type: "number" },
    { key: "employees", label: "Employees", type: "number" },
    {
      key: "subcontractorCost",
      label: "Annual subcontractor cost ($)",
      type: "number",
    },
  ],
};

const text = (value: unknown) =>
  value === undefined || value === null ? "" : String(value).trim();
/** One recorded fact about an item, as written. */
export const itemFact = (item: AmsItem, key: string) =>
  text(item.data.values[key]);
/** An address on one line, without the country. */
export const addressLine = (address: AmsItem["data"]["address"]) =>
  [
    address.line1,
    address.line2,
    address.city,
    [address.state, address.postalCode].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(", ");
/** Where a vehicle is kept or a property stands. Older records keep it as a fact. */
export const itemAddress = (item: AmsItem) =>
  addressLine(item.data.address) || itemFact(item, "address");
/** What an item is called in a list. */
export function itemName(item: AmsItem) {
  if (item.data.kind !== "vehicle" && item.data.kind !== "equipment")
    return item.data.name;
  const made = ["year", "make", "model"]
    .map((key) => itemFact(item, key))
    .filter(Boolean);
  return made.length > 1 ? made.join(" ") : item.data.name;
}
/** A recorded number as forms print it: 38000 is 38,000. Anything else stays as written. */
export const formNumber = (value: string) =>
  /^\d+(\.\d+)?$/.test(value)
    ? Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 })
    : value;
const labelled = (label: string, value: string) => value && `${label} ${value}`;
const dollars = (value: string) => value && `$${formNumber(value)}`;
/** An item in one line, with what tells it from the others. */
export function itemLine(item: AmsItem) {
  const fact = (key: string) => itemFact(item, key);
  const details: Record<AmsItemKind, string[]> = {
    vehicle: [labelled("VIN", fact("vin"))],
    equipment: [
      labelled("serial number", fact("serialNumber")),
      labelled("value", dollars(fact("equipmentValue"))),
    ],
    driver: [
      labelled("born", formDate(fact("dateOfBirth"))),
      labelled(
        "license",
        [fact("licenseState"), fact("licenseNumber")].filter(Boolean).join(" "),
      ),
    ],
    location: [itemAddress(item), fact("occupancy")],
    building: [
      itemAddress(item),
      fact("construction"),
      labelled("built", fact("yearBuilt")),
    ],
    payroll: [
      [labelled("class", fact("classCode")), fact("classification")]
        .filter(Boolean)
        .join(" "),
      labelled("annual payroll", dollars(fact("annualPayroll"))),
      labelled("employees", fact("employees")),
    ],
    operations: [fact("operations")],
  };
  const name = itemName(item);
  return [name, ...details[item.data.kind].filter((part) => part !== name)]
    .filter(Boolean)
    .join(", ");
}
/** Everything recorded about an item, for someone who can't open the record. */
export function itemDetails(item: AmsItem) {
  const { kind, description, values } = item.data;
  const known = ITEM_FACTS[kind];
  // A name made of the year, make and model already says them.
  const named =
    itemName(item) === item.data.name ? [] : ["year", "make", "model"];
  const rows = [
    ["Address", addressLine(item.data.address)],
    ...known
      .filter(({ key }) => !named.includes(key))
      .map(({ key, label, type }) => {
        const value = itemFact(item, key);
        return [
          label.replace(" ($)", ""),
          type === "date"
            ? formDate(value)
            : type === "boolean"
              ? value && (value === "true" ? "Yes" : "No")
              : label.endsWith("($)")
                ? dollars(value)
                : value,
        ];
      }),
    ...Object.keys(values)
      .filter((key) => !known.some((field) => field.key === key))
      .map((key) => [key === "address" ? "Address" : key, itemFact(item, key)]),
    ["Details", description],
  ];
  return rows
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join("; ");
}
/** A calendar date as forms print it. */
export const formDate = (value: string | null | undefined) => {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  return parts ? `${parts[2]}/${parts[3]}/${parts[1]}` : (value ?? "");
};
/** A coverage in one line. */
export const coverageLine = (coverage: AmsCoverage) =>
  [
    [coverage.name, coverage.limit].filter(Boolean).join(": "),
    coverage.deductible && `deductible ${coverage.deductible}`,
  ]
    .filter(Boolean)
    .join(", ");

/** The coverages, items and interests a line of business usually has. */
export interface LineContents {
  coverages: readonly string[];
  items: readonly AmsItemKind[];
  interests: readonly AmsInterestType[];
}
const auto = [
  "Medical payments",
  "Uninsured / underinsured motorist",
  "Comprehensive",
  "Collision",
];
const ownAuto = [
  "Bodily injury liability",
  "Property damage liability",
  ...auto,
];
const liability = [
  "Each occurrence",
  "Damage to rented premises",
  "Medical expense",
  "Personal and advertising injury",
  "General aggregate",
  "Products / completed operations aggregate",
];
const property = [
  "Building",
  "Business personal property",
  "Business income",
];
const financed = ["lienholder", "loss_payee", "lessor"] as const;
const everything: LineContents = {
  coverages: [],
  items: [
    "vehicle",
    "driver",
    "building",
    "location",
    "equipment",
    "payroll",
    "operations",
  ],
  interests: Object.keys(AMS_INTEREST_TYPES) as AmsInterestType[],
};
const claims: LineContents = {
  coverages: ["Each claim", "Aggregate"],
  items: ["operations"],
  interests: ["additional_insured"],
};
/** Common names, not a carrier's or a state's own wording. People edit what doesn't fit. */
const USUAL: Record<string, LineContents> = {
  "Personal auto": {
    coverages: [...ownAuto, "Rental reimbursement", "Towing and labor"],
    items: ["vehicle", "driver"],
    interests: financed,
  },
  Motorcycle: {
    coverages: ownAuto,
    items: ["vehicle", "driver"],
    interests: financed,
  },
  "Recreational vehicle": {
    coverages: [...ownAuto, "Vacation liability", "Personal effects"],
    items: ["vehicle", "driver"],
    interests: financed,
  },
  Homeowners: {
    coverages: [
      "Dwelling",
      "Other structures",
      "Personal property",
      "Loss of use",
      "Personal liability",
      "Medical payments to others",
    ],
    items: ["building"],
    interests: ["mortgagee", "additional_insured"],
  },
  Condo: {
    coverages: [
      "Dwelling",
      "Personal property",
      "Loss of use",
      "Personal liability",
      "Medical payments to others",
      "Loss assessment",
    ],
    items: ["building"],
    interests: ["mortgagee", "additional_insured"],
  },
  Renters: {
    coverages: [
      "Personal property",
      "Loss of use",
      "Personal liability",
      "Medical payments to others",
    ],
    items: ["building"],
    interests: ["additional_insured", "other"],
  },
  "Mobile home": {
    coverages: [
      "Dwelling",
      "Other structures",
      "Personal property",
      "Loss of use",
      "Personal liability",
      "Medical payments to others",
    ],
    items: ["building"],
    interests: ["mortgagee", "lienholder"],
  },
  "Dwelling fire": {
    coverages: [
      "Dwelling",
      "Other structures",
      "Personal property",
      "Fair rental value",
      "Premises liability",
    ],
    items: ["building"],
    interests: ["mortgagee", "additional_insured"],
  },
  Flood: {
    coverages: ["Building", "Contents"],
    items: ["building"],
    interests: ["mortgagee"],
  },
  "Personal umbrella": {
    coverages: ["Each occurrence", "Retained limit"],
    items: ["vehicle", "driver", "building"],
    interests: [],
  },
  Boat: {
    coverages: [
      "Hull and equipment",
      "Watercraft liability",
      "Medical payments",
      "Trailer",
    ],
    items: ["equipment"],
    interests: ["lienholder", "loss_payee"],
  },
  "Personal inland marine": {
    coverages: ["Scheduled personal property"],
    items: ["equipment"],
    interests: ["loss_payee"],
  },
  "General liability": {
    coverages: liability,
    items: ["location", "operations"],
    interests: ["additional_insured", "other"],
  },
  "Commercial property": {
    coverages: [...property, "Extra expense", "Equipment breakdown"],
    items: ["building", "location"],
    interests: ["mortgagee", "loss_payee", "additional_insured"],
  },
  "Business owners": {
    coverages: [...property, ...liability],
    items: ["building", "location", "operations"],
    interests: ["mortgagee", "loss_payee", "additional_insured"],
  },
  "Commercial package": {
    coverages: [...property, ...liability],
    items: ["building", "location", "equipment", "operations"],
    interests: ["mortgagee", "loss_payee", "additional_insured"],
  },
  "Commercial auto": {
    coverages: [
      "Combined single limit",
      ...auto,
      "Hired auto liability",
      "Non-owned auto liability",
    ],
    items: ["vehicle", "driver"],
    interests: [...financed, "additional_insured"],
  },
  "Garage liability": {
    coverages: [
      "Garage liability, each accident",
      "Garage liability, aggregate",
      "Garagekeepers",
    ],
    items: ["location", "vehicle", "driver"],
    interests: ["additional_insured", "loss_payee"],
  },
  "Workers compensation": {
    coverages: [
      "Workers compensation",
      "Employers liability, each accident",
      "Employers liability, disease each employee",
      "Employers liability, disease policy limit",
    ],
    items: ["payroll", "location"],
    interests: [],
  },
  "Commercial umbrella": {
    coverages: ["Each occurrence", "Aggregate", "Retained limit"],
    items: ["operations"],
    interests: ["additional_insured"],
  },
  "Excess liability": {
    coverages: ["Each occurrence", "Aggregate"],
    items: ["operations"],
    interests: ["additional_insured"],
  },
  "Inland marine": {
    coverages: [
      "Scheduled equipment",
      "Unscheduled tools and equipment",
      "Rented or leased equipment",
    ],
    items: ["equipment", "location"],
    interests: financed,
  },
  "Builders risk": {
    coverages: [
      "Completed value",
      "Materials in transit",
      "Materials at another location",
    ],
    items: ["building"],
    interests: ["mortgagee", "loss_payee", "additional_insured"],
  },
  "Professional liability": claims,
  "Directors & officers": claims,
  "Employment practices": claims,
  "Management liability": claims,
  Cyber: {
    ...claims,
    coverages: [
      "Each claim",
      "Aggregate",
      "Ransomware and extortion",
      "Business interruption",
    ],
  },
  Crime: {
    coverages: [
      "Employee theft",
      "Forgery or alteration",
      "Computer and funds transfer fraud",
    ],
    items: ["location"],
    interests: ["loss_payee"],
  },
  "Liquor liability": {
    coverages: ["Each common cause", "Aggregate"],
    items: ["location"],
    interests: ["additional_insured"],
  },
  "Surety bond": {
    coverages: ["Bond amount"],
    items: ["operations"],
    interests: ["other"],
  },
  "NY disability & paid family leave": {
    coverages: ["Statutory disability", "Paid family leave"],
    items: ["payroll"],
    interests: [],
  },
};
/** A line this list doesn't know can have any item or interest. */
export const usualContents = (line: string): LineContents =>
  USUAL[lineKey(line)] ?? everything;
