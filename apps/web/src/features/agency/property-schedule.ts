import {
  AmsExposureSchema,
  readCsvRows,
  type AmsBuildingSchedule,
  type AmsData,
  type AmsRecord,
} from "@openams/contracts";

export type Building = AmsData<"exposures">;
export type Exposure = AmsRecord<"exposures">;

// Older buildings may already declare their unit count as an exposure fact.
// Carry it into the roll so a partial file cannot look like a complete year's rent.
export function scheduleForRoll(schedule: AmsBuildingSchedule | null | undefined, facts: unknown) {
  if (schedule?.units !== undefined || !facts || typeof facts !== "object" || !("units" in facts))
    return schedule;
  const text = String(facts.units).trim();
  if (!/^\d+$/.test(text)) return schedule;
  const units = Number(text);
  return units > 0 && units <= 1_000_000 ? { rentRoll: [], ...schedule, units } : schedule;
}

export function rentSummary(schedule?: AmsBuildingSchedule | null) {
  const roll = schedule?.rentRoll ?? [];
  const count = roll.length;
  const units = schedule?.units ?? (count || undefined);
  const missing = roll.filter(
    (row) => row.use !== "vacant" && row.monthlyRentCents === undefined,
  ).length;
  const monthly = roll.reduce((sum, row) => sum + (row.monthlyRentCents ?? 0), 0);
  const incomplete = count > 0 && (missing > 0 || count !== units);
  return {
    units,
    monthly,
    missing,
    incomplete,
    annual: count ? (incomplete ? undefined : monthly * 12) : schedule?.annualRentCents,
    commercial: roll.filter((row) => row.use === "commercial").length,
    vacant: roll.filter((row) => row.use === "vacant").length,
  };
}

export function numeric(text: string, currency = false) {
  const raw = currency ? text.replace(/^\$\s*/, "") : text;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return;
  const value = Number(raw.replaceAll(",", ""));
  if (value > 1_000_000_000 || (!currency && !Number.isInteger(value))) return;
  return value;
}

export function buildingValueCents(data: Building) {
  const dollars = numeric(String(data.values.buildingValue ?? "").trim(), true);
  return dollars === undefined ? undefined : Math.round(dollars * 100);
}

// Give each building a row. Keep occupant names and lease details in a separate file.
const factColumns = [
  "Construction",
  "Year built",
  "Sq ft",
  "Stories",
  "Units",
  "Roof year",
  "Wiring year",
  "Plumbing year",
  "Heating year",
  "Sprinklered",
  "Building value",
  "Annual rental income",
] as const;
export const buildingColumns = [
  "Building",
  "Address",
  "Address 2",
  "City",
  "State",
  "ZIP",
  "Country",
  ...factColumns,
];
const dollars = (cents?: number) => (cents === undefined ? "" : (cents / 100).toFixed(2));
export function buildingFacts(data: Building, format = dollars) {
  const { values: v, buildingSchedule: s } = data;
  const rent = rentSummary(scheduleForRoll(s, v));
  const facts = {
    Construction: v.construction,
    "Year built": v.yearBuilt,
    "Sq ft": v.squareFeet,
    Stories: s?.stories,
    Units: rent.units,
    "Roof year": v.roofYear,
    "Wiring year": s?.wiringYear,
    "Plumbing year": s?.plumbingYear,
    "Heating year": s?.heatingYear,
    Sprinklered:
      typeof v.sprinklered === "boolean" ? (v.sprinklered ? "Yes" : "No") : v.sprinklered,
    "Building value": format(buildingValueCents(data)),
    "Annual rental income": format(rent.annual),
    "Income basis": rent.incomplete
      ? "Incomplete rent roll"
      : s?.rentRoll.length
        ? "Monthly rent × 12"
        : rent.annual !== undefined
          ? "Entered annual income"
          : "",
  };
  return [...factColumns, "Income basis" as const].map((label) => [label, facts[label]] as const);
}
export function statementRows(insured: string, buildings: Building[]) {
  return [
    ["Insured", ...buildingColumns, "Income basis"],
    ...buildings.map((data) => {
      const { name, address: a } = data;
      return [
        insured,
        name,
        a.line1,
        a.line2,
        a.city,
        a.state,
        a.postalCode,
        a.country,
        ...buildingFacts(data).map(([, value]) => value),
      ];
    }),
  ];
}

export const unitColumns = [
  "Building",
  "Address",
  "Unit",
  "Tenant",
  "Use",
  "Sq ft",
  "Monthly rent",
  "Lease start",
  "Lease end",
] as const;

export function rentRollRows(buildings: Building[]) {
  return [
    [...unitColumns, "Certificate review"],
    ...buildings.flatMap((data) =>
      (data.buildingSchedule?.rentRoll ?? []).map((row) => [
        data.name,
        data.address.line1,
        row.unit,
        row.tenant,
        row.use,
        row.squareFeet,
        dollars(row.use === "vacant" ? 0 : row.monthlyRentCents),
        row.leaseStart,
        row.leaseEnd,
        row.use === "commercial" ? "Check certificate" : "",
      ]),
    ),
  ];
}

export const importLimit = 100;
const key = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
export function buildingKey(data: Building) {
  return [data.name, data.address.line1, data.address.line2, data.address.city, data.address.state]
    .map(key)
    .join("\n");
}

/** Create-only. Review the whole CSV before offering any writes to the selected account. */
export function readBuildings(csv: string, accountId: string, existing: Building[]) {
  const [first, ...rows] = readCsvRows(csv, { maxBytes: 200_000 });
  if (!rows.length || rows.length > importLimit)
    throw new Error(`Include a header and 1 to ${importLimit} buildings.`);
  const headers = first.map(key);
  const allowed = buildingColumns.map(key);
  if (
    !headers.includes("building") ||
    new Set(headers).size !== headers.length ||
    headers.some((h) => !allowed.includes(h))
  )
    throw new Error(
      "Use the building template. Include Building and remove unknown or repeated columns.",
    );
  const seen = new Set(existing.map(buildingKey));
  return rows.map((cells, index) => {
    function invalid(message: string): never {
      throw new Error(`Row ${index + 2} · ${message}`);
    }
    if (cells.length !== headers.length) invalid("Check column count and quotes around commas.");
    const field = (label: string) => cells[headers.indexOf(key(label))] ?? "";
    const number = (label: string, currency = false) => {
      const text = field(label);
      if (!text) return;
      const value = numeric(text, currency);
      if (value === undefined)
        invalid(
          `Check ${label}. Use ${currency ? "dollars with up to two decimals" : "whole numbers"}.`,
        );
      if (/year/i.test(label) && !/^[1-9]\d{3}$/.test(text))
        invalid(`Use four digits for ${label}.`);
      return value;
    };
    const sprinklered = field("Sprinklered").toLowerCase();
    if (sprinklered && !["yes", "no", "true", "false"].includes(sprinklered))
      invalid("Use Yes, No or a blank for Sprinklered.");
    const values: Building["values"] = {};
    if (field("Construction")) values.construction = field("Construction");
    if (sprinklered) values.sprinklered = ["yes", "true"].includes(sprinklered);
    for (const [name, label] of [
      ["squareFeet", "Sq ft"],
      ["yearBuilt", "Year built"],
      ["roofYear", "Roof year"],
      ["buildingValue", "Building value"],
    ]) {
      const value = number(label, name === "buildingValue");
      if (value !== undefined) values[name] = value;
    }
    const annual = number("Annual rental income", true);
    const parsed = AmsExposureSchema.safeParse({
      accountId,
      kind: "building",
      name: field("Building"),
      values,
      address: {
        line1: field("Address"),
        line2: field("Address 2"),
        city: field("City"),
        state: field("State").toUpperCase(),
        postalCode: field("ZIP"),
        country: field("Country").toUpperCase() || "US",
      },
      buildingSchedule: {
        stories: number("Stories"),
        units: number("Units"),
        wiringYear: number("Wiring year"),
        plumbingYear: number("Plumbing year"),
        heatingYear: number("Heating year"),
        annualRentCents: annual === undefined ? undefined : Math.round(annual * 100),
      },
    });
    if (!parsed.success)
      return invalid(
        `Check ${String(parsed.error.issues[0].path.at(-1))}. ${parsed.error.issues[0].message}`,
      );
    const id = buildingKey(parsed.data);
    if (seen.has(id))
      invalid(
        "This building is already in the account or file. Remove the duplicate before importing.",
      );
    seen.add(id);
    return parsed.data;
  });
}
