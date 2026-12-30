import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MigrationAccept } from "../src/features/agency/migration-accept";
import {
  ACCEPT_SET,
  acceptableDrafts,
  acceptCommand,
  heldDrafts,
  type MigrationRow,
} from "../src/features/agency/migration-model";
import type { AmsRecord } from "../src/features/agency/model";

// Fictional terms. Only what the acceptance rules read is filled in.
const term = (n: number, data: Record<string, unknown> = {}) =>
  ({
    id: `pol_${n}`,
    kind: "policies",
    version: n,
    data: {
      number: `EX-${n}`,
      status: "draft",
      premiumCents: 100000,
      sourceReference: `Legacy export:acct-${n}`,
      ...data,
    },
  }) as unknown as AmsRecord<"policies">;
const row = (record: AmsRecord, over: Partial<MigrationRow> = {}): MigrationRow => ({
  kind: "policies",
  file: "policies.csv",
  identity: record.id,
  title: record.id,
  record,
  outcome: "Matched",
  checks: ["Review draft term"],
  ...over,
});

const rows = [
  row(term(1)),
  row(term(2)),
  // The same term in a second file is counted once.
  row(term(2), { file: "policies.batch-002.csv" }),
  row(term(3), { outcome: "Different" }),
  row(term(4), { checks: ["Review draft term", "Producer differs"] }),
  row(term(5), { outcome: "Outside files" }),
  row(term(6, { sourceReference: " " })),
  row(term(7, { status: "active" }), { checks: [] }),
];
assert.deepEqual(
  acceptableDrafts(rows).map((p) => p.id),
  ["pol_1", "pol_2"],
);
assert.equal(heldDrafts(rows), 4);
assert.equal(ACCEPT_SET, 50);
const sent = acceptCommand(acceptableDrafts(rows), "Checked against the book report", "cmd_1");
assert.equal(sent.action, "policy.issueMany");
assert.equal(sent.recordId, "pol_1");
assert.equal(sent.expectedVersion, 1);
assert.deepEqual(sent.data, {
  policies: [
    { id: "pol_1", version: 1 },
    { id: "pol_2", version: 2 },
  ],
});
assert.equal(sent.reason, "Checked against the book report");

const panel = (list: MigrationRow[]) =>
  renderToStaticMarkup(
    createElement(MigrationAccept, { source: "Legacy export", rows: list, saved: () => {} }),
  ).replace(/<!-- -->/g, "");
const shown = panel(rows);
assert.match(shown, /Accept imported terms/);
assert.match(shown, /<strong>2 terms<\/strong> from Legacy export are still drafts/);
assert.match(shown, /\$2,000\.00 base premium/);
assert.match(shown, /4 terms cannot be accepted together because they differ/);
assert.match(shown, /Review and accept 2 terms/);
// Nothing is offered until the manager opens the review.
assert.doesNotMatch(shown, /<form/);

const none = panel(rows.slice(3, 4));
assert.match(none, /No draft terms agree with their source rows yet\./);
assert.match(none, /1 term cannot be accepted together because it differs/);
assert.doesNotMatch(none, /Review and accept/);

// Nothing to say about a book with no drafts.
assert.equal(panel([rows[7]]), "");

console.log("migration acceptance regression passed.");
