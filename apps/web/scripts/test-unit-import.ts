import assert from "node:assert/strict";
import { AmsExposureSchema, MAX_RENT_UNITS } from "@openams/contracts";
import { csvText } from "../src/features/agency/csv-export";
import {
  rentRollRows,
  rentSummary,
  scheduleForRoll,
  statementRows,
  unitColumns,
} from "../src/features/agency/property-schedule";
import {
  reviewUnits,
  unitFileBytes,
  unitFileRows,
  type UnitTarget,
} from "../src/features/agency/unit-import-model";

const north: UnitTarget = {
  name: "Example North",
  street: "10 Sample Lane",
  schedule: {
    stories: 2,
    units: 3,
    wiringYear: 2005,
    annualRentCents: 1300000,
    rentRoll: [{ unit: "1A", tenant: "", use: "vacant" }],
  },
};
const south: UnitTarget = { name: "Example South", street: "20 Sample Lane" };
const original = structuredClone(north);
// A partial file for a building that predates schedules still has a known total.
for (const units of [24, "24"]) {
  const schedule = scheduleForRoll(undefined, { units });
  const [change] = reviewUnits("Unit,Rent\n1A,1300", [{ ...south, schedule }]).changes;
  assert.equal(change.schedule.units, 24);
  assert.equal(rentSummary(change.schedule).annual, undefined);
  const saved = AmsExposureSchema.parse({
    kind: "building",
    accountId: "example",
    name: "Example Annex",
    values: { units },
    buildingSchedule: { rentRoll: change.schedule.rentRoll },
  });
  assert.match(csvText(statementRows("Example Account", [saved])), /Incomplete rent roll/);
}
assert.equal(scheduleForRoll(north.schedule, { units: 24 }), north.schedule);
for (const units of ["24 flats", -1, true, 0, 1.2, 1_000_001])
  assert.equal(scheduleForRoll(undefined, { units }), undefined);
const plan = reviewUnits(
  csvText([
    [...unitColumns],
    [
      " example  NORTH ",
      "10 Sample Lane",
      "1b",
      'Example "Shop", LLC',
      "Commercial",
      "1,400",
      "$1,210.35",
      "2/29/2028",
      "2029-02-28",
    ],
    ["Example South", "", "1B", "Example Occupant", "", "", "0", "", ""],
    ["Example North", "", "01", "", "other", "", "999.99", "", ""],
    ["Example North", "", " 1a ", "", "vacant", "", "0.00", "", ""],
  ]),
  [north, south],
);
assert.deepEqual(plan.problems, []);
assert.equal(plan.count, 3);
assert.equal(plan.skipped, 1);
assert.equal(plan.changes.length, 2);
const [first, second] = plan.changes;
assert.equal(first.target, north);
assert.deepEqual(
  first.additions.map((item) => item.row),
  [2, 4],
);
assert.deepEqual(first.schedule.rentRoll[1], {
  unit: "1b",
  use: "commercial",
  tenant: 'Example "Shop", LLC',
  squareFeet: 1400,
  monthlyRentCents: 121035,
  leaseStart: "2028-02-29",
  leaseEnd: "2029-02-28",
});
assert.equal(first.schedule.rentRoll[2].unit, "01");
assert.equal(first.schedule.rentRoll[0].unit, "1A");
assert.deepEqual({ ...first.schedule, rentRoll: [] }, { ...north.schedule, rentRoll: [] });
assert.equal(rentSummary(first.schedule).annual, (121035 + 99999) * 12);
assert.equal(second.schedule.rentRoll[0].use, "residential");
assert.equal(rentSummary(second.schedule).annual, 0);
assert.deepEqual(north, original, "A preview must not mutate the existing roll");

const pasted = reviewUnits(
  "Unit #\tTenant name\tRent\tSquare feet\tLease end date\n01\tExample Resident\t$1,205.1\t1,500\t12/1/2027\n02\t\t\t\t",
  [south],
);
assert.equal(pasted.count, 2);
assert.equal(pasted.changes[0].schedule.rentRoll[0].monthlyRentCents, 120510);
assert.equal(pasted.changes[0].schedule.rentRoll[0].leaseEnd, "2027-12-01");
assert.equal(pasted.changes[0].schedule.rentRoll[1].monthlyRentCents, undefined);
assert.equal(rentSummary(pasted.changes[0].schedule).annual, undefined);
const partial = reviewUnits("Unit,Rent\n2,600", [north]);
assert.equal(partial.changes[0].schedule.units, 3);
assert.equal(rentSummary(partial.changes[0].schedule).annual, undefined);

const blocked = (text: string, reason: RegExp, targets: UnitTarget[] = [south]) => {
  const result = reviewUnits(text, targets);
  assert.match(result.problems.join("\n"), reason);
  assert.deepEqual(result.changes, []);
  assert.equal(result.count, 0);
};
blocked("Unit,Rent\nA,500\n a ,700", /Row 3 .*repeats row 2/);
blocked('\nUnit,Tenant\nA,"Two\nlines"\n,\n\na,Duplicate', /Row 6 .*repeats row 3/);
assert.equal(reviewUnits("\nUnit\tRent\n\nA\t600", [south]).changes[0].additions[0].row, 4);
blocked(
  "Building,Unit,Rent\nExample South,1A,900\nExample North,1a,500",
  /Row 3 .*different details/,
  [north, south],
);
blocked("Unit,Tenant\n,Example Occupant", /Row 2 .*unit number/);
blocked("Unit,Use\nA,office", /residential, commercial/);
blocked("Unit,Use,Tenant\nA,vacant,Example Occupant", /vacant unit/);
blocked("Unit,Use,Rent\nA,vacant,0.01", /vacant unit/);
blocked("Unit,Lease start,Lease end\n1,2027-04-01,2027-03-31", /Lease end must/);
blocked("Unit,Lease start\nA,2/29/2027", /YYYY-MM-DD/);
blocked("Unit,Lease end\nA,2027-15-01", /Lease end/);
blocked("Unit,Rent\nA,2,000", /columns/);
blocked("Unit,Sq ft\nA,0", /whole number/);
blocked("Unit,Address\n1,Other Road", /does not match/);
blocked("Unit,Building\n1,Another building", /does not match/);
blocked("Building,Unit\n,1", /building name/, [north, south]);
const twin = { ...north, street: "11 Sample Lane" };
blocked("Building,Unit\nExample North,1", /Several buildings/, [north, twin]);
const located = reviewUnits("Building,Address,Unit\nExample North,11 sample lane,1", [north, twin]);
assert.equal(located.changes[0].target, twin);
for (const rent of ["-5", "20.444", "1000000001", "1e20", "=1+1", "$", "1 000", '"12,00"'])
  blocked("Unit,Rent\n1," + rent, /monthly rent/);
const issues = reviewUnits("Unit,Rent\n1,400\n2,-90\n3,5.333", [south]);
assert.equal(issues.problems.length, 2);
assert.deepEqual(issues.changes, []);
assert.throws(() => reviewUnits("Unit\n1", [north, south]), /choose a building/i);
assert.throws(() => reviewUnits("Unit,Rent,Monthly rent\n1,700,800", [north]), /only one/);
assert.throws(() => reviewUnits("Tenant\nExample Occupant", [north]), /Unit column/);
assert.throws(() => reviewUnits("Unit,accountId\n1,new", [north]), /Unknown column/);
assert.throws(() => reviewUnits('Unit,Tenant\n1,"Name', [north]), /unclosed/);
assert.throws(() => reviewUnits("Unit\n", [north]), /header/);
assert.throws(() => reviewUnits("Unit\n" + "é".repeat(unitFileBytes / 2), [north]), /1 MB/);
assert.throws(() => reviewUnits("Unit\n" + "A\n".repeat(unitFileRows + 1), [north]), /header/);

const large =
  "Unit,Rent\n" + Array.from({ length: MAX_RENT_UNITS }, (_, i) => i + 1 + ",2000.01").join("\n");
assert.equal(reviewUnits(large, [south]).count, MAX_RENT_UNITS);
blocked(large, /Limit of 250.*including 1/, [north]);
blocked(large + "\n251,500", /Limit of 250/);
const fullFile = Array.from({ length: 8 }, (_, i) => ({ ...south, name: "Example " + i }));
const all = fullFile.flatMap((t) =>
  Array.from({ length: MAX_RENT_UNITS }, (_, i) => [t.name, i + 1, 900]),
);
assert.equal(
  reviewUnits(csvText([["Building", "Unit", "Monthly rent"], ...all]), fullFile).count,
  unitFileRows,
);

// The exported rent roll can be rechecked, including formula-protected text and zero-rent vacancies.
const source = AmsExposureSchema.parse({
  accountId: "example",
  kind: "building",
  name: north.name,
  address: { line1: north.street },
  buildingSchedule: {
    ...first.schedule,
    rentRoll: [
      ...first.schedule.rentRoll,
      {
        unit: "+Room",
        use: "commercial",
        tenant: "=Example",
        monthlyRentCents: 80000,
      },
    ],
  },
});
const csv = csvText(rentRollRows([source]));
assert.match(csv, /'=Example/);
const again = reviewUnits(csv, [{ ...north, schedule: source.buildingSchedule }]);
assert.deepEqual(again.problems, []);
assert.equal(again.count, 0);
assert.equal(again.skipped, 4);
assert.doesNotMatch(
  csvText(statementRows("Example Account", [source])),
  /Shop|=Example|2028-02-29/,
);
console.log(
  "Unit import review, building matching, validation, roll totals, limits and CSV reimport passed.",
);
