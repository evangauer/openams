import { Pencil } from "lucide-react";
import { money } from "./model";
import {
  buildingValueCents,
  rentSummary,
  buildingFacts,
  scheduleForRoll,
  type Building,
} from "./property-schedule";

const amount = (value?: number) => (value === undefined ? "—" : money(value));
function total(values: (number | undefined)[]) {
  if (values.some((value) => value === undefined)) return "Incomplete";
  const cents = values.reduce<number>((sum, value) => sum + value!, 0);
  return Number.isSafeInteger(cents) ? money(cents) : "Over limit";
}

export function BuildingList({
  buildings,
  edit,
}: {
  buildings: Building[];
  edit?: (index: number) => void;
}) {
  const rents = buildings.map((b) => rentSummary(scheduleForRoll(b.buildingSchedule, b.values)));
  const values = buildings.map(buildingValueCents);
  const incomplete = rents.some((r) => r.annual === undefined) || values.includes(undefined);
  if (!buildings.length) return null;
  return (
    <>
      <dl className="rr-totals">
        <div>
          <dt>Buildings</dt>
          <dd>{buildings.length}</dd>
        </div>
        <div>
          <dt>Building value</dt>
          <dd>{total(values)}</dd>
        </div>
        <div>
          <dt>Annual rental income</dt>
          <dd>{total(rents.map((r) => r.annual))}</dd>
        </div>
      </dl>
      {incomplete && (
        <p className="rr-warning">
          Missing amounts stay blank in the SOV. Check each building before sharing.
        </p>
      )}
      <ul className="rr-buildings">
        {buildings.map(({ name, address: a, buildingSchedule: s }, i) => {
          const rent = rents[i];
          return (
            <li key={`${name}:${a.line1}:${i}`}>
              <div className="rr-heading">
                <div>
                  <strong>{name}</strong>
                  <p>
                    {[a.line1, a.line2, a.city, a.state, a.postalCode].filter(Boolean).join(", ") ||
                      "Address missing"}
                  </p>
                </div>
                {edit && (
                  <button
                    type="button"
                    className="agency-button"
                    aria-label={`Edit ${name} and rent roll`}
                    onClick={() => edit(i)}
                  >
                    <Pencil size={14} /> Edit
                  </button>
                )}
              </div>
              <div className="rr-line">
                <span>
                  {rent.units === undefined
                    ? "Units unknown"
                    : `${rent.units} ${rent.units === 1 ? "unit" : "units"}`}
                </span>
                <span>{amount(values[i])} building value</span>
                <span>{amount(rent.annual)} annual rent</span>
              </div>
              {rent.incomplete && (
                <p className="rr-warning">Check the unit count and missing rents.</p>
              )}
              {rent.commercial > 0 && (
                <p className="rr-warning">
                  {rent.commercial === 1
                    ? "Check the commercial tenant’s certificate."
                    : `Check certificates for ${rent.commercial} commercial units.`}
                </p>
              )}
              <details>
                <summary>
                  {s?.rentRoll.length ? "Building details and rent roll" : "Building details"}
                </summary>
                <dl className="rr-facts">
                  {buildingFacts(buildings[i], amount).map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value === undefined || value === "" ? "—" : String(value)}</dd>
                    </div>
                  ))}
                </dl>
                {!!s?.rentRoll.length && (
                  <>
                    <p>
                      {money(rent.monthly)} monthly rent recorded · {rent.vacant} vacant
                    </p>
                    {s.rentRoll.map((row) => (
                      <div className="rr-tenant" key={row.unit}>
                        <span>
                          <strong>Unit {row.unit}</strong>
                          {row.tenant && ` · ${row.tenant}`}
                        </span>
                        <span>
                          {row.use === "vacant" ? "Vacant" : amount(row.monthlyRentCents)}
                        </span>
                        <p>
                          {[
                            row.use === "vacant" ? "" : row.use,
                            row.squareFeet ? row.squareFeet.toLocaleString("en-US") + " sq ft" : "",
                            row.leaseStart || row.leaseEnd
                              ? `${row.leaseStart || "—"} to ${row.leaseEnd || "—"}`
                              : "",
                            row.use === "commercial" ? "Check certificate" : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                    ))}
                  </>
                )}
              </details>
            </li>
          );
        })}
      </ul>
    </>
  );
}
