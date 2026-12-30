// The carrier and market directory (carrier-model.ts, carriers.tsx, carrier-reach.tsx).
// Fictional carriers only.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AmsCarrierSchema, carrierIndex, findCarrier } from "@openams/contracts";
import {
  carrierCommand,
  carrierNameOptions,
  commissionLabel,
  contactLine,
  directory,
  listed,
  matchesCarrier,
  parseRate,
  rateLabel,
  type Carrier,
} from "../src/features/agency/carrier-model";
import type { AgencySession, AmsRecord, Book } from "../src/features/agency/model";

// A dialog opens in a portal, which a static render leaves out. Stand in plain
// wrappers so the entry form itself can be read.
const parts = ["Dialog", "DialogContent", "DialogHeader", "DialogTitle", "DialogDescription", "DialogBody", "DialogFooter"];
const dialog = `data:text/javascript,${encodeURIComponent(parts.map((name) => `export const ${name} = (p) => p.children;`).join(""))}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css"))
      return { url: "data:text/javascript,export%20default%20{}", shortCircuit: true };
    if (specifier.endsWith("components/ui/dialog") && context.parentURL?.endsWith("carrier-editor.tsx"))
      return { url: dialog, shortCircuit: true };
    return next(specifier, context);
  },
});
const { Carriers } = await import("../src/features/agency/carriers");
const { CarrierReach } = await import("../src/features/agency/carrier-reach");
const { CarrierEditor } = await import("../src/features/agency/carrier-editor");
const { MarketSubmissions } = await import("../src/features/agency/market-submissions");

assert.equal(rateLabel(1500), "15%");
assert.equal(rateLabel(1250), "12.5%");
assert.equal(rateLabel(null), "");
assert.equal(parseRate(" 12.5% "), 1250);
assert.equal(parseRate("0"), 0);
assert.equal(parseRate(""), null);
for (const bad of ["15 percent", "100.5", "-1", "12.345"]) assert.ok(Number.isNaN(parseRate(bad)), bad);
assert.deepEqual(listed("Cyber\n\n cyber \nGeneral liability\r\nGeneral  Liability."), ["Cyber", "General liability"]);
assert.equal(commissionLabel({ newCommissionBps: 1500, renewalCommissionBps: null }), "New 15%");
assert.equal(commissionLabel({ newCommissionBps: null, renewalCommissionBps: null }), "");

const entry = (id: string, data: Record<string, unknown>, archivedAt: string | null = null) =>
  ({ id, kind: "carriers", version: "v1", archivedAt, data: AmsCarrierSchema.parse(data) }) as unknown as Carrier;
const lakeshore = entry("car_1", {
  name: "Lakeshore Mutual",
  aliases: ["Lakeshore Mutual Ins Co"],
  lines: ["General liability", "Commercial auto", "Business owners", "Liquor liability"],
  submissionEmail: "newbusiness@lakeshore.example.test",
  portalUrl: "https://agents.lakeshore.example.test",
  agencyCode: "LM-4471",
  newCommissionBps: 1500,
  renewalCommissionBps: 1250,
  contacts: [
    { id: "a", name: "Dana Example", role: "Underwriter", email: "dana@lakeshore.example.test", phone: "555-0161" },
    { id: "b", name: "Marcus Example", role: "Marketing rep" },
    { id: "c", name: "Third Example" },
  ],
});
const summit = entry("car_2", { name: "Summit Specialty", type: "wholesaler" });
const retired = entry("car_3", { name: "Retired Casualty" }, "2026-01-01T00:00:00.000Z");
const term = (id: string, carrier: string, premiumCents: number, extra: Record<string, unknown> = {}) =>
  ({
    id,
    kind: "policies",
    archivedAt: null,
    data: { carrier, premiumCents, status: "active", effectiveDate: "2026-06-01", expirationDate: "2099-06-01", cancellationDate: null, ...extra },
  }) as unknown as AmsRecord<"policies">;
const deal = (id: string, closedAt: string | null, markets: { carrier: string; status: string }[]) =>
  ({ id, kind: "opportunities", archivedAt: null, data: { closedAt, markets } }) as unknown as AmsRecord<"opportunities">;
const book = {
  carriers: [summit, lakeshore, retired],
  policies: [
    term("p1", "Lakeshore Mutual", 400000),
    term("p2", "LAKESHORE MUTUAL INS. CO.", 250000),
    term("p3", "Taconic Mutual", 120000),
    term("p4", "taconic  mutual", 80000),
    term("p5", "Retired Casualty", 50000),
    // Not active today: a draft and an expired term.
    term("p6", "Lakeshore Mutual", 999999, { status: "draft" }),
    term("p7", "Lakeshore Mutual", 999999, { effectiveDate: "2024-06-01", expirationDate: "2025-06-01" }),
  ],
  opportunities: [
    deal("o1", null, [
      { carrier: "Summit Specialty", status: "submitted" },
      { carrier: "Lakeshore Mutual", status: "declined" },
      { carrier: "Riverbend Indemnity", status: "planned" },
    ]),
    deal("o2", "2026-11-01T00:00:00.000Z", [{ carrier: "Summit Specialty", status: "quoted" }]),
    // Only planned: nothing has been sent.
    deal("o3", null, [{ carrier: "Summit Specialty", status: "planned" }]),
  ],
} as unknown as Book;
const { rows, unlisted, index } = directory(book, "2026-12-01");
assert.deepEqual(
  rows.map((r) => [r.record.data.name, r.activeTerms, r.premiumCents, r.openMarkets]),
  [
    ["Lakeshore Mutual", 2, 650000, 0],
    ["Summit Specialty", 0, 0, 1],
  ],
);
// Names no entry answers to, with an archived entry's name among them.
assert.deepEqual(
  unlisted.map((u) => [u.name, u.activeTerms, u.premiumCents, u.openMarkets]),
  [
    ["Taconic Mutual", 2, 200000, 0],
    ["Retired Casualty", 1, 50000, 0],
    ["Riverbend Indemnity", 0, 0, 0],
  ],
);
assert.equal(findCarrier(index, "lakeshore mutual ins co")?.id, "car_1");
assert.equal(findCarrier(carrierIndex(book.carriers as Carrier[]), "Retired Casualty"), undefined);
assert.deepEqual(carrierNameOptions(book), ["Lakeshore Mutual", "Summit Specialty"]);
assert.equal(matchesCarrier(rows[0], "dana"), true);
assert.equal(matchesCarrier(rows[0], "commercial AUTO"), true);
assert.equal(matchesCarrier(rows[0], "LM-4471"), true);
assert.equal(matchesCarrier(rows[1], "dana"), false);
assert.equal(contactLine(lakeshore.data.contacts[1]), "Marcus Example · Marketing rep");
const created = carrierCommand(summit.data, undefined, "cmd_1");
assert.deepEqual([created.action, created.recordId, created.expectedVersion], ["create", undefined, undefined]);
const updated = carrierCommand(summit.data, summit, "cmd_2");
assert.deepEqual([updated.action, updated.recordId, updated.expectedVersion, updated.kind], ["update", "car_2", "v1", "carriers"]);

const html = (node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(node).replace(/<!-- -->/g, "");
const session = (role: string) =>
  ({
    timeZone: "America/Chicago",
    actor: { role },
    members: [],
    writableKinds: ["viewer", "accountant"].includes(role) ? [] : ["carriers"],
  }) as unknown as AgencySession;
const page = (role: string, shown: Book = book) =>
  html(createElement(Carriers, { book: shown, session: session(role), saved: () => {}, navigate: () => {}, edit: () => {} }));
const manager = page("manager");
assert.match(manager, /<h1>Carriers and markets<\/h1>/);
assert.match(manager, /Add carrier or market/);
assert.match(manager, /Wholesalers <span>1<\/span>/);
assert.match(manager, /<strong>Lakeshore Mutual<\/strong><small>Carrier · also Lakeshore Mutual Ins Co<\/small>/);
assert.match(manager, /newbusiness@lakeshore\.example\.test/);
assert.match(manager, /Dana Example · Underwriter · dana@lakeshore\.example\.test · 555-0161 · \+2/);
assert.match(manager, /General liability, Commercial auto, Business owners \+1/);
assert.match(manager, /New 15% · Renewal 12\.5%/);
assert.match(manager, /2 active terms/);
assert.match(manager, /No submission address/);
assert.match(manager, /On your records, not in the directory \(3\)/);
assert.match(manager, /<strong>Riverbend Indemnity<\/strong><\/span><span>0 active terms<small>Planned market<\/small>/);
assert.match(manager, /Add to directory/);
assert.match(manager, /Archived entries/);
// A viewer reads the directory and is offered no way to change it.
const viewer = page("viewer");
assert.match(viewer, /Lakeshore Mutual/);
assert.doesNotMatch(viewer, /Add carrier or market|Add to directory|Archived entries/);
assert.doesNotMatch(page("member"), /Archived entries/);
assert.match(page("manager", { ...book, carriers: [] } as Book), /The directory is empty\. Start with the names already on your policies/);
assert.match(page("manager", {} as Book), /Add the carriers, wholesalers and MGAs/);

const reach = html(createElement(CarrierReach, { entry: lakeshore, name: "Lakeshore Mutual" }));
assert.match(reach, /Lakeshore Mutual · Carrier · Agency code LM-4471/);
assert.match(reach, /href="mailto:newbusiness@lakeshore\.example\.test"/);
assert.match(reach, /agents\.lakeshore\.example\.test<\/a>/);
assert.match(reach, /1 more contact in the directory/);
assert.match(html(createElement(CarrierReach, { entry: summit, name: "Summit Specialty" })), /No submission address or contact recorded yet\./);
assert.match(html(createElement(CarrierReach, { entry: undefined, name: "Unknown Casualty" })), /Not in the carrier and market directory\./);
assert.equal(html(createElement(CarrierReach, { entry: undefined, name: " " })), "");
// Nothing here says a submission went anywhere.
assert.doesNotMatch(manager + reach, /\bsent\b|submitted to/i);

// The entry form: a member keeps contacts current, a manager sets commission and archives.
const form = (role: string, props: Record<string, unknown>) =>
  html(createElement(CarrierEditor, { session: session(role), saved: () => {}, close: () => {}, ...props } as never));
const asManager = form("manager", { row: rows[0] });
assert.match(asManager, /Lakeshore Mutual/);
assert.match(asManager, /2 active terms · \$6,500(\.00)? · 0 open submissions/);
assert.match(asManager, /value="dana@lakeshore\.example\.test"/);
assert.match(asManager, /value="15"/);
assert.match(asManager, />Archive<\/button>/);
assert.match(asManager, /Save changes/);
assert.doesNotMatch(asManager, /<fieldset[^>]*disabled/);
const asMember = form("member", { row: rows[0] });
assert.match(asMember, /<fieldset[^>]*disabled/);
assert.match(asMember, /Set by an administrator or manager\./);
assert.doesNotMatch(asMember, />Archive</);
assert.match(asMember, /Save changes/);
assert.match(asMember, /<fieldset disabled=""><div class="op-grid"><label class="agency-field"><span>New business \(%\)/);
const asViewer = form("viewer", { row: rows[0] });
assert.doesNotMatch(asViewer, /Save changes|>Archive</);
assert.match(asViewer, /<form><fieldset disabled="">/);
assert.match(asViewer, />Close</);
const fresh = form("manager", { name: "Taconic Mutual" });
assert.match(fresh, /value="Taconic Mutual"/);
assert.match(fresh, /Add to directory/);
assert.doesNotMatch(fresh, />Archive</);

// A market row offers the directory's names and shows how to reach the one typed.
const markets = [
  { id: "m1", carrier: "lakeshore mutual ins co", status: "planned", submittedOn: null, premiumCents: null, reference: "", terms: "" },
  { id: "m2", carrier: "Unknown Casualty", status: "planned", submittedOn: null, premiumCents: null, reference: "", terms: "" },
];
const row = (names: string[]) =>
  html(
    createElement(MarketSubmissions, {
      markets: markets as never,
      original: [],
      currentPremium: null,
      today: "2026-12-01",
      readOnly: false,
      update: () => {},
      showActivity: () => {},
      locked: false,
      dirty: false,
      directory: index,
      directoryNames: names,
    }),
  );
const offered = row(carrierNameOptions(book));
assert.match(offered, /<datalist id="op-market-names"><option value="Lakeshore Mutual"><\/option><option value="Summit Specialty"><\/option><\/datalist>/);
assert.match(offered, /list="op-market-names"/);
assert.match(offered, /Lakeshore Mutual · Carrier · Agency code LM-4471/);
assert.match(offered, /Not in the carrier and market directory\./);
// An agency with no directory sees the form as before.
assert.doesNotMatch(row([]), /cd-reach/);

console.log("carrier directory regression passed.");
