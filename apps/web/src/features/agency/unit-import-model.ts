import {
  AmsBuildingScheduleSchema,
  AmsDate,
  AmsRentUnitSchema,
  MAX_RENT_UNITS,
  readCsvRows,
  type AmsBuildingSchedule,
  type AmsRentUnit,
} from "@openams/contracts";
import { numeric, unitColumns, type Exposure } from "./property-schedule";

export const unitFileBytes = 1024 * 1024;
export const unitFileRows = 2000;

export type UnitTarget = {
  name: string;
  street: string;
  schedule?: AmsBuildingSchedule | null;
  // Only the account import has a saved record. Keep its reviewed version through confirmation.
  record?: Exposure;
};

type Column = (typeof unitColumns)[number] | "Certificate review";
const key = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
const headings = new Map<string, Column>();
for (const column of [...unitColumns, "Certificate review"] as const)
  headings.set(key(column), column);
for (const alias of ["unit #", "unit number", "apt", "apartment", "suite"])
  headings.set(alias, "Unit");
headings.set("building name", "Building");
headings.set("street address", "Address");
headings.set("tenant name", "Tenant");
headings.set("resident", "Tenant");
headings.set("sqft", "Sq ft");
headings.set("square feet", "Sq ft");
headings.set("rent", "Monthly rent");
headings.set("monthly rent ($)", "Monthly rent");
headings.set("lease start date", "Lease start");
headings.set("lease end date", "Lease end");

function date(value: string, label: string) {
  if (!value) return;
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = parts
    ? [parts[3], parts[1].padStart(2, "0"), parts[2].padStart(2, "0")].join("-")
    : value;
  if (!AmsDate.safeParse(iso).success)
    throw new Error("Check " + label + ". Use YYYY-MM-DD or M/D/YYYY.");
  return iso;
}

function parseUnit(field: (name: Column) => string) {
  const rent = field("Monthly rent");
  const dollars = rent ? numeric(rent, true) : undefined;
  if (rent && dollars === undefined)
    throw new Error("Enter monthly rent in dollars with up to two decimals, or leave it blank.");
  const area = field("Sq ft");
  const squareFeet = area ? numeric(area) : undefined;
  if (area && !squareFeet) throw new Error("Enter a positive whole number for Sq ft.");
  const parsed = AmsRentUnitSchema.safeParse({
    unit: field("Unit"),
    use: key(field("Use")) || "residential",
    tenant: field("Tenant"),
    squareFeet,
    monthlyRentCents: dollars === undefined ? undefined : Math.round(dollars * 100),
    leaseStart: date(field("Lease start"), "Lease start"),
    leaseEnd: date(field("Lease end"), "Lease end"),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue.path[0] === "use")
      throw new Error("Choose residential, commercial, vacant or other for Use.");
    throw new Error(
      (issue.path.length ? "Check " + issue.path[0].toString() + ". " : "") + issue.message,
    );
  }
  return parsed.data;
}

function sameUnit(a: AmsRentUnit, b: AmsRentUnit) {
  // Vacancies export as $0 even when the original rent field was empty.
  return (
    a.use === b.use &&
    a.tenant === b.tenant &&
    a.squareFeet === b.squareFeet &&
    (a.use === "vacant" || a.monthlyRentCents === b.monthlyRentCents) &&
    a.leaseStart === b.leaseStart &&
    a.leaseEnd === b.leaseEnd
  );
}

function groupFor(target: UnitTarget) {
  const existing = target.schedule?.rentRoll ?? [];
  return {
    target,
    seen: new Map<string, number>(),
    existing: new Map(existing.map((row) => [row.unit.trim().toLowerCase(), row])),
    additions: [] as { row: number; unit: AmsRentUnit }[],
    skipped: 0,
  };
}

/** A complete, local review. No IDs or account information are accepted from the file. */
export function reviewUnits(text: string, targets: UnitTarget[]) {
  const separator = text
    .trimStart()
    .split(/[\r\n]/, 1)[0]
    .includes("\t")
    ? "\t"
    : ",";
  const numbers: number[] = [];
  const [header, ...rows] = readCsvRows(text, {
    maxBytes: unitFileBytes,
    separator,
    onRowNumber: (row) => numbers.push(row),
  });
  if (!rows.length || rows.length > unitFileRows)
    throw new Error("Include a header and 1 to " + unitFileRows + " units.");
  const columns: Column[] = [];
  for (const label of header) {
    const name = headings.get(key(label));
    if (!name)
      throw new Error(
        "Unknown column “" + label.slice(0, 60) + "”. Use the headings in the unit template.",
      );
    if (columns.includes(name)) throw new Error("Include only one " + name + " column.");
    columns.push(name);
  }
  if (!columns.includes("Unit"))
    throw new Error("Include a Unit column with a number or name for each unit.");
  if (targets.length !== 1 && !columns.includes("Building"))
    throw new Error("Choose a building or include a Building column.");
  const groups = new Map<UnitTarget, ReturnType<typeof groupFor>>();
  const problems: string[] = [];
  const exported = columns.includes("Certificate review");
  rows.forEach((cells, index) => {
    const row = numbers[index + 1];
    try {
      if (cells.length !== columns.length)
        throw new Error("Check the number of columns and quotes around commas.");
      const field = (name: Column) => {
        const value = cells[columns.indexOf(name)] ?? "";
        // Undo the spreadsheet protection applied by csvText to exported text fields.
        return exported && ["Building", "Address", "Unit", "Tenant"].includes(name)
          ? value.replace(/^'(?=[=+@-])/, "")
          : value;
      };
      const name = key(field("Building"));
      const street = key(field("Address"));
      if (targets.length !== 1 && !name)
        throw new Error("Enter a building name or choose one building above.");
      const matches = targets.filter(
        (t) => (!name || key(t.name) === name) && (!street || key(t.street) === street),
      );
      if (matches.length === 0)
        throw new Error(
          "Building or street address does not match. Check the name and address or add the building first.",
        );
      if (matches.length > 1)
        throw new Error(
          "Several buildings match. Include the street in Address or choose one building.",
        );
      const target = matches[0];
      const group = groups.get(target) ?? groupFor(target);
      groups.set(target, group);
      const unit = parseUnit(field);
      const id = unit.unit.toLowerCase();
      const earlier = group.seen.get(id);
      if (earlier)
        throw new Error("Unit " + unit.unit + " repeats row " + earlier + " in this building.");
      group.seen.set(id, row);
      const old = group.existing.get(id);
      if (old) {
        if (!sameUnit(old, unit))
          throw new Error(
            "Unit " +
              unit.unit +
              " already has different details. Remove this row and edit the unit separately.",
          );
        group.skipped++;
      } else group.additions.push({ row, unit });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      problems.push("Row " + row + " · " + error.message);
    }
  });
  const changes = [];
  let count = 0;
  let skipped = 0;
  for (const { target, additions, skipped: matches } of groups.values()) {
    skipped += matches;
    if (!additions.length) continue;
    const existing = target.schedule?.rentRoll ?? [];
    const label = target.name || "This building";
    if (existing.length + additions.length > MAX_RENT_UNITS) {
      problems.push(
        label +
          " · Limit of " +
          MAX_RENT_UNITS +
          " units including " +
          existing.length +
          " already on the roll.",
      );
      continue;
    }
    const schedule = {
      ...target.schedule,
      rentRoll: [...existing, ...additions.map((item) => item.unit)],
    };
    if (!AmsBuildingScheduleSchema.safeParse(schedule).success) {
      problems.push(label + " · Check the existing building fields and units before importing.");
      continue;
    }
    changes.push({ target, additions, schedule });
    count += additions.length;
  }
  if (problems.length) return { problems, changes: [], count: 0, skipped: 0 };
  return { problems, changes, count, skipped };
}

export type UnitReview = ReturnType<typeof reviewUnits>;
