import assert from "node:assert/strict";
import {
  accountTerms,
  datePrefix,
  initialDates,
  orderAccounts,
} from "../src/features/agency/account-dates";
import type { Book, AmsRecord } from "../src/features/agency/model";

for (const value of ["Jan 2027", "January 2027", "2027-01"])
  assert.equal(datePrefix(value), "2027-01");
for (const value of ["1/4/27", "01/04/2027", "Jan 4, 2027", "2027-01-04"])
  assert.equal(datePrefix(value), "2027-01-04");
assert.equal(datePrefix("Janet 2027"), "");
const policy = (
  accountId: string,
  expirationDate: string,
  status = "draft",
) => ({
  data: {
    accountId,
    effectiveDate: "2026" + expirationDate.slice(4),
    expirationDate,
    status,
  },
});
const book = {
  accounts: [{ id: "a", data: { consolidatedAccountIds: ["old"] } }],
  policies: [
    policy("a", "2026-02-01"),
    policy("old", "2027-01-04"),
    policy("a", "2027-05-01"),
    policy("b", "2027-03-02", "active"),
    policy("c", "2027-01-04", "cancelled"),
    { ...policy("a", "2027-01-01"), archivedAt: "2026-10-01" },
  ],
} as unknown as Book;
const day = "2026-12-26";
const terms = accountTerms(book, day, initialDates, "");
assert.equal(terms.size, 2);
assert.equal(terms.get("a")?.expirationDate, "2027-01-04");
assert.equal(
  accountTerms(book, day, initialDates, "2026-05").get("a")?.expirationDate,
  "2027-05-01",
);
const view = {
  ...initialDates,
  from: "2027-01-04",
  to: "2027-03-02",
  sort: "desc" as const,
};
const rows = ["a", "c", "b"].map((id) => ({ id })) as AmsRecord[];
assert.deepEqual(
  orderAccounts(rows, accountTerms(book, day, view, ""), view, "").map(
    (r) => r.id,
  ),
  ["b", "a"],
);
assert.deepEqual(
  orderAccounts(rows, terms, { ...initialDates, sort: "asc" }, "").map(
    (r) => r.id,
  ),
  ["a", "b", "c"],
);
assert.equal(
  accountTerms(book, day, { ...view, field: "effectiveDate" }, "").size,
  0,
);
assert.equal(accountTerms(book, day, view, "2027-05").size, 0);
