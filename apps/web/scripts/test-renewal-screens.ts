// What the renewal screens print: late dates in red wherever a renewal's work is listed, plain
// ones once it is finished, the dates the follow-ups window starts with, and which market is
// the current carrier. Fictional records only.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AmsAccountSchema,
  AmsCarrierSchema,
  AmsOpportunitySchema,
  AmsPolicySchema,
  AmsRenewalSchema,
  AmsRenewalSheetSchema,
  type AmsRecord,
} from "@openams/contracts";
import { HistoryProvider, historyKey } from "../src/features/agency/history";
import { HISTORY, dateLabel, today, type AgencySession, type Book } from "../src/features/agency/model";
import { daysAfter } from "../src/features/agency/sale-model";

// A dialog opens in a portal, which a static render leaves out. Stand in plain
// wrappers so the form itself can be read.
const parts = ["Dialog", "DialogContent", "DialogHeader", "DialogTitle", "DialogDescription", "DialogBody", "DialogFooter"];
const dialog = `data:text/javascript,${encodeURIComponent(parts.map((name) => `export const ${name} = (p) => p.children;`).join(""))}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css"))
      return { url: "data:text/javascript,export%20default%20{}", shortCircuit: true };
    if (specifier.endsWith("components/ui/dialog") && /(?:account-workflows|binding-dialog)\.tsx$/.test(context.parentURL ?? ""))
      return { url: dialog, shortCircuit: true };
    return next(specifier, context);
  },
});
const { WorkflowDialog, workflowSteps } = await import("../src/features/agency/account-workflows");
const { RenewalDashboard } = await import("../src/features/agency/renewal-dashboard");
const { RenewalMarketing } = await import("../src/features/agency/renewal-marketing");
const { BindingDialog } = await import("../src/features/agency/binding-dialog");
const { PacketSelection } = await import("../src/features/agency/submission-review");
const { Servicing } = await import("../src/features/agency/servicing");

const day = today("UTC");
const on = (days: number) => daysAfter(day, days);
const record = (kind: string, id: string, data: unknown) => ({ kind, id, version: "v1", revision: 1, archivedAt: null, data });
const account = record("accounts", "account", AmsAccountSchema.parse({ name: "Fixture Paper", status: "active" })) as unknown as AmsRecord<"accounts">;
const term = (id: string, ends: number, patch: Record<string, unknown> = {}) =>
  record("policies", id, AmsPolicySchema.parse({
    accountId: account.id, number: `EQ-${id}`, line: "Equipment", carrier: "Fixture Mutual",
    effectiveDate: on(ends - 365), expirationDate: on(ends), premiumCents: 160000, status: "active", ...patch,
  })) as unknown as AmsRecord<"policies">;
const renewal = (id: string, policyId: string, ends: number, followUp: number) =>
  record("renewals", id, AmsRenewalSchema.parse({
    accountId: account.id, title: "Equipment renewal", policyIds: [policyId], expirationDate: on(ends),
    nextAction: `Step on ${id}`, followUpDate: on(followUp), ownerId: "member",
  }));
const sheet = (id: string, ends: number, followUp: number) =>
  record("renewalsheets", id, AmsRenewalSheetSchema.parse({
    accountId: account.id, expirationDate: on(ends),
    markets: [{ carrier: "Fixture North", access: "", status: "submitted", premiumCents: null, followUp: "", followUpDate: on(followUp), declineReason: "" }],
  }));
const session = {
  actor: { userId: "member", tenantId: "fixture", name: "Fixture Member", role: "manager" },
  members: [{ id: "member", name: "Fixture Member", role: "manager", active: true, email: "member@example.test" }],
  timeZone: "UTC",
  readableKinds: ["accounts", "policies", "renewals", "renewalsheets"],
  writableKinds: ["accounts", "policies", "renewals", "renewalsheets"],
} as unknown as AgencySession;
const book = {
  accounts: [account],
  policies: [
    term("late", 20),
    term("later", 50),
    term("ended", -5),
    term("next", 360, { effectiveDate: on(-5), previousPolicyId: "ended" }),
  ],
  renewals: [renewal("late", "late", 20, -2), renewal("later", "later", 50, 3)],
  renewalsheets: [sheet("open", 20, -1), sheet("finished", -5, -30)],
} as unknown as Book;
book[HISTORY] = new Set([historyKey(book, account.id)]);

const nothing = () => {};
const listState = { filter: "All", pick: nothing, query: "", search: nothing, mine: false, assign: nothing, lastRow: { current: null } };
const print = (book: Book, screen: ReactNode) =>
  renderToStaticMarkup(createElement(HistoryProvider, { book, setBook: nothing, session, children: screen }));
const timesIn = (markup: string) => [...markup.matchAll(/<time([^>]*)>([^<]*)<\/time>/g)]
  .map(([, attributes, text]) => [/class="agency-overdue"/.test(attributes), text]);
const dashboard = (where: { accountId?: string; date?: string }, records = book) => {
  const props = { listState, leaveSheet: { current: null }, book: records, session, navigate: nothing, open: nothing, saved: nothing, ...where };
  return print(records, createElement(RenewalDashboard, props as unknown as Parameters<typeof RenewalDashboard>[0]));
};
const dates = (...what: Parameters<typeof dashboard>) => timesIn(dashboard(...what));
// The list: how late a passed step is, in red. A step still to come is just its date.
assert.deepEqual(dates({}), [
  [true, "2 days overdue"],
  [false, dateLabel(on(3))],
]);
// The sheet says the same for each market, until nothing on that date needs a renewal.
assert.deepEqual(dates({ accountId: account.id, date: on(20) }), [[true, "1 day overdue"]]);
assert.deepEqual(dates({ accountId: account.id, date: on(-5) }), [[false, dateLabel(on(-30))]]);
// So does its heading: a date that passed is only late while something still renews on it.
const heading = (date: string, records = book) =>
  dashboard({ accountId: account.id, date }, records).match(/<strong( class="\w+")?>(\d+ days \w+)<\/strong>/)!.slice(1);
assert.deepEqual([heading(on(20)), heading(on(-5))], [[' class="soon"', "20 days left"], [undefined, "5 days past"]]);
const unrenewed = { ...book, policies: book.policies!.filter(({ id }) => id !== "next") } as Book;
unrenewed[HISTORY] = new Set([historyKey(unrenewed, account.id)]);
assert.deepEqual(heading(on(-5), unrenewed), [' class="late"', "5 days past"]);

// The follow-ups window starts with the spread dates, inside the policy's term.
const [policy] = book.policies as AmsRecord<"policies">[];
for (const chosen of [policy, undefined]) {
  const window = renderToStaticMarkup(
    createElement(WorkflowDialog, {
      account, session, policy: chosen, saved: nothing, close: nothing, returnFocus: { current: null },
    }),
  );
  assert.deepEqual(
    [...window.matchAll(/type="date"[^>]*value="([^"]*)"/g)].map(([, date]) => date),
    workflowSteps(chosen ? "broker" : "renewal", day, chosen?.data.expirationDate).map((step) => step.dueDate),
  );
}

// A market is the current carrier by any name the carrier list has for it.
const deal = record("opportunities", "deal", AmsOpportunitySchema.parse({
  accountId: account.id, producerId: "member", title: "Equipment renewal", line: "Equipment", targetYear: 2027, stage: "ready",
  renewal: { caseId: "late", policyId: "late", policyRevision: 1, policyVersion: "a".repeat(64), at: new Date().toISOString(), by: "member" },
  preparation: { requirements: [{ id: "renewal_losses", label: "Loss runs", status: "received" }, { id: "renewal_exposures", label: "Exposures", status: "received" }] },
  markets: ["Fixture Mutual Insurance Company", "Fixture North"].map((carrier, n) => ({ id: `m${n}`, carrier, status: "planned" })),
}));
const marketed = {
  ...book,
  renewals: [{ ...renewal("late", "late", 20, -2), data: { ...renewal("late", "late", 20, -2).data as object, marketing: [{ policyId: "late", opportunityId: "deal" }] } }],
  opportunities: [deal],
  carriers: [record("carriers", "mutual", AmsCarrierSchema.parse({ name: "Fixture Mutual", aliases: ["Fixture Mutual Insurance Company"] }))],
} as unknown as Book;
marketed[HISTORY] = new Set([historyKey(marketed, account.id)]);
const page = (book: Book) => print(book, createElement(RenewalMarketing, {
  book, session, caseId: "late", policyId: "late", navigate: nothing, open: nothing, edit: nothing, saved: nothing,
} as unknown as Parameters<typeof RenewalMarketing>[0]));
assert.deepEqual(
  [...page(marketed).matchAll(/<strong>([^<]*)<\/strong><small>([^<]*)<\/small>/g)].map(([, ...cells]) => cells),
  [["Fixture Mutual Insurance Company", "Incumbent"], ["Fixture North", "Alternative"]],
);

// What a carrier or the client still owes is late once its day has passed. What came in isn't,
// and neither is anything on work that ended.
const asking = (more: object = {}, rest: object = {}) => ({
  ...deal,
  data: {
    ...(deal.data as Record<string, unknown>),
    preparation: { requirements: [
      { id: "renewal_losses", label: "Loss runs", status: "received", dueDate: on(-9), note: "", marketId: null },
      { id: "renewal_exposures", label: "Exposures", status: "requested", dueDate: on(-4), note: "", marketId: null },
    ] },
    markets: [{ id: "m1", carrier: "Fixture North", status: "submitted", submittedOn: on(-10), tracking: { activityId: "event", followUpOn: on(-3), lastContactOn: on(-10) } }],
    ...more,
  },
  ...rest,
});
const withDeal = (opportunity: unknown) => {
  const records = { ...marketed, opportunities: [opportunity] } as unknown as Book;
  records[HISTORY] = new Set([historyKey(records, account.id)]);
  return records;
};
const running = withDeal(asking()), ended = withDeal(asking({ stage: "lost", closedAt: `${on(-1)}T12:00:00.000Z` }));
const step = [true, "2 days overdue"], asked = [true, "4 days overdue"];
// Its next step, the exposures, the carrier, and the first of these as the next review.
assert.deepEqual(timesIn(page(running)).filter(([late]) => late), [step, asked, [true, "3 days overdue"], asked]);
assert.ok(page(running).includes(`Due ${dateLabel(on(-9))}</p>`));
assert.deepEqual(timesIn(page(ended)).filter(([late]) => late), [step, step]);
assert.ok(page(ended).includes(`Due ${dateLabel(on(-4))}</p>`) && page(ended).includes(`Follow up ${dateLabel(on(-3))}`));
// The sheet lists the same market, under the one typed on it.
const sheetDates = (records: Book) => dates({ accountId: account.id, date: on(20) }, records);
assert.deepEqual(sheetDates(running), [[true, "3 days overdue"], [true, "1 day overdue"]]);
assert.deepEqual(sheetDates(ended), [[true, "1 day overdue"]]);

// A packet says by when it needs what is missing, and a policy's servicing what its renewal waits for.
const packet = print(running, createElement(PacketSelection, {
  record: running.opportunities![0], book: running, day, update: nothing, edit: nothing,
  selection: { type: "packet", marketId: "m1", documentIds: [] },
} as unknown as Parameters<typeof PacketSelection>[0]));
assert.deepEqual(timesIn(packet), [[true, "4 days overdue"]]);
assert.match(packet, new RegExp(`Exposures · due ${dateLabel(on(-4))} · `));
const servicing = print(running, createElement(Servicing, {
  book: running, session, policyId: "late", navigate: nothing, open: nothing, edit: nothing, saved: nothing,
}));
assert.deepEqual(timesIn(servicing), [step]);
assert.match(servicing, new RegExp(`Step on late · ${dateLabel(on(-2))} · `));

// So it is with the conditions of a client's choice, until it is bound, stopped or closed.
const condition = (id: string, status: string, due: number) =>
  ({ id, label: `Fixture ${id}`, status, dueBefore: "request", dueDate: on(due), evidence: "" });
const stamp = { by: "member", at: `${on(-8)}T12:00:00.000Z` };
const chosen = {
  selected: stamp, quoteRevision: 1, marketId: "m1", decisionOn: on(-8), chosenBy: "Dana Example", authorization: "Email",
  applicant: account.data.name, carrier: "Fixture North", line: "Equipment", effectiveDate: on(20), expirationDate: on(385),
  premiumCents: 150000, quoteReference: "Quote 1", proposalReference: "Proposal 1", terms: "As quoted", recipient: "", instructions: "",
  reviewOn: null, conditions: [condition("photos", "open", -6), condition("signature", "satisfied", -7)],
};
const conditions = (binding: object, more: object = {}) => {
  const record = asking({ binding: { ...chosen, ...binding }, ...more });
  const shown = print(running, createElement(BindingDialog, {
    record, book: running, session, saved: nothing, filed: nothing, back: nothing, close: nothing, open: nothing, navigate: nothing,
  } as unknown as Parameters<typeof BindingDialog>[0]));
  for (const due of [-6, -7]) assert.ok(shown.includes(`Due ${dateLabel(on(due))}`));
  return timesIn(shown);
};
assert.deepEqual(conditions({}), [[true, "6 days overdue"]]);
assert.deepEqual(conditions({ stopped: { ...stamp, reason: "The client changed their mind" } }), []);
assert.deepEqual(conditions({}, { stage: "lost", closedAt: `${on(-1)}T12:00:00.000Z` }), []);

// And with a term the carrier sent that someone has to check.
const waiting = {
  ...withDeal(asking({ binding: { ...chosen, confirmation: stamp, download: { reviewId: "review", policyId: "next", status: "held" } } })),
  downloadreviews: [record("downloadreviews", "review", {
    opportunityId: "deal", kind: "renewal", number: "EQ-next", facts: { premiumCents: null }, differences: ["Premium"], followUpOn: on(-8),
  })],
} as unknown as Book;
waiting[HISTORY] = new Set([historyKey(waiting, account.id)]);
session.carrierFilesEnabled = true;
assert.match(page(waiting), /<h2>Carrier download · [^<]*<\/h2><strong>Unassigned · <time[^>]* class="agency-overdue"[^>]*>8 days overdue</);
console.log("Late renewal dates are red until the work is finished, the follow-ups window opens with spread dates, and the current carrier is known by any of its names.");
