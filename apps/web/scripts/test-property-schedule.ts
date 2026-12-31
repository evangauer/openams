import assert from "node:assert/strict";
import {
  AmsExposureSchema,
  AmsBuildingScheduleSchema,
  MAX_RENT_UNITS,
  readCsvRows,
  type AmsRentUnit,
} from "@openams/contracts";
import {
  buildingColumns,
  buildingValueCents,
  readBuildings,
  rentRollRows,
  rentSummary,
  statementRows,
} from "../src/features/agency/property-schedule";
import { csvText } from "../src/features/agency/csv-export";

const residence: AmsRentUnit = {
  unit: "A",
  use: "residential",
  tenant: "Example occupant",
  monthlyRentCents: 100025,
  squareFeet: 850,
  leaseStart: "2028-02-29",
  leaseEnd: "2029-02-28",
};
const shop: AmsRentUnit = {
  unit: "B",
  use: "commercial",
  tenant: "=Sample Shop",
  monthlyRentCents: 150099,
};
const vacant: AmsRentUnit = { unit: "C", use: "vacant", tenant: "" };
const roll = [residence, shop, vacant];
const legacy = AmsExposureSchema.parse({
  name: "Example Court",
  accountId: "example",
  kind: "building",
});
assert.equal(legacy.buildingSchedule, undefined);
assert.equal(buildingValueCents(legacy), undefined);
assert.equal(rentSummary().annual, undefined);
assert.equal(rentSummary({ annualRentCents: 0, rentRoll: [] }).annual, 0);
assert.equal(rentSummary({ annualRentCents: 1234, units: 16, rentRoll: [] }).annual, 1234);
assert.deepEqual(rentSummary({ annualRentCents: 100, rentRoll: roll }), {
  units: 3,
  monthly: 250124,
  annual: 3001488,
  missing: 0,
  incomplete: false,
  commercial: 1,
  vacant: 1,
});
assert.equal(rentSummary({ rentRoll: [vacant] }).annual, 0);
assert.equal(rentSummary({ rentRoll: [{ ...shop, monthlyRentCents: 0 }] }).annual, 0);
for (const incomplete of [
  { units: 2, rentRoll: roll },
  { units: 4, rentRoll: roll },
  { rentRoll: [{ ...shop, monthlyRentCents: undefined }] },
]) {
  const result = rentSummary({ ...incomplete, annualRentCents: 90000 });
  assert.equal(result.incomplete, true);
  assert.equal(result.annual, undefined);
}
assert(AmsBuildingScheduleSchema.safeParse({ rentRoll: roll }).success);
for (const invalid of [
  { stories: 1.5 },
  { wiringYear: 82 },
  { units: 0 },
  { annualRentCents: -1 },
  { custom: true },
  { rentRoll: [residence, { ...shop, unit: " a " }] },
  {
    rentRoll: Array.from({ length: MAX_RENT_UNITS + 1 }, (_, i) => ({
      ...vacant,
      unit: String(i),
    })),
  },
  ...[
    { unit: "" },
    { squareFeet: -1 },
    { monthlyRentCents: 1.5 },
    { leaseEnd: "2028-02-28" },
    { leaseStart: "2027-02-29" },
    { use: "vacant" },
  ].map((patch) => ({ rentRoll: [{ ...residence, ...patch }] })),
])
  assert.equal(AmsBuildingScheduleSchema.safeParse(invalid).success, false);
assert(
  !AmsExposureSchema.safeParse({ ...legacy, kind: "vehicle", buildingSchedule: { rentRoll: roll } })
    .success,
);

const headings =
  "Building,ZIP,Address,Sq ft,Construction,Year built,Stories,Units,Roof year,Wiring year,Heating year,Plumbing year,Sprinklered,Building value,Annual rental income";
const source =
  '"=Sample, Court",01234,4 Example Road,"2,400",Frame,1988,2,3,2020,2013,2014,2012,No,"$800,120.01","25,000"';
const csv = headings + "\n" + source;
const [building] = readBuildings("\uFEFF" + csv, "demo", []);
assert.equal(building.accountId, "demo");
assert.equal(building.address.postalCode, "01234");
assert.equal(building.values.sprinklered, false);
assert.equal(building.values.squareFeet, 2400);
assert.equal(buildingValueCents(building), 80012001);
assert.equal(building.buildingSchedule?.annualRentCents, 2500000);
assert.equal(building.buildingSchedule?.wiringYear, 2013);
assert.equal(building.buildingSchedule?.heatingYear, 2014);
assert.equal(building.buildingSchedule?.plumbingYear, 2012);
assert.throws(() => readBuildings(csv, "demo", [building]), /Row 2/);
for (const bad of [
  csv + "\n" + source.toLowerCase(),
  csv.replace("No", "Perhaps"),
  csv.replace("1988", "19"),
  csv.replace("800,120.01", "800,120.001"),
  csv.replace("25,000", "-50"),
  csv.replace("25,000", "25,00"),
  csv.replace("Stories", "ZIP"),
  csv.replace("Stories", "Unmapped"),
  csv.replace("Court", 'Court"'),
  csv + ",extra",
  "Building\n" + Array.from({ length: 101 }, (_, i) => String(i)).join("\n"),
])
  assert.throws(() => readBuildings(bad, "demo", []), bad);
const [empty] = readBuildings("Building,Units,Building value\nAnnex,,0", "demo", []);
assert.equal(empty.buildingSchedule?.units, undefined);
assert.equal(buildingValueCents(empty), 0);
building.buildingSchedule!.rentRoll = roll;
const statement = csvText(statementRows("Example insured", [building, legacy]));
assert.doesNotMatch(statement, /Example occupant|Sample Shop|leaseStart|2029-02-28|25000\.00/);
const [names, first, second] = readCsvRows(statement);
assert.deepEqual(names.slice(1, -1), buildingColumns);
assert.equal(names.length, first.length);
assert.equal(first[names.indexOf("Building")], "'=Sample, Court");
assert.equal(first[names.indexOf("Annual rental income")], "30014.88");
assert.equal(first[names.indexOf("Sprinklered")], "No");
assert.equal(second[names.indexOf("Building value")], "");
assert.equal(second[names.indexOf("Annual rental income")], "");
const units = readCsvRows(csvText(rentRollRows([building, legacy])));
assert.equal(units.length, 4);
assert.equal(units[2][3], "'=Sample Shop");
assert.equal(units[2].at(-1), "Check certificate");
assert.equal(units[1].at(-1), "");
assert.equal(units[3][6], "0.00");
console.log(
  "Property schedules preserve blanks, calculate income once and separate tenant details from the SOV.",
);
