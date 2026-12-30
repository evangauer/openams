// What the renewal screens print: late dates in red on the list and the sheet, plain ones on
// a finished sheet, and the dates the follow-ups window starts with. Fictional records only.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AmsAccountSchema,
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
const parts = ["Dialog", "DialogContent", "DialogHeader", "DialogTitle", "DialogDescription"];
const dialog = `data:text/javascript,${encodeURIComponent(parts.map((name) => `export const ${name} = (p) => p.children;`).join(""))}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css"))
      return { url: "data:text/javascript,export%20default%20{}", shortCircuit: true };
    if (specifier.endsWith("components/ui/dialog") && context.parentURL?.endsWith("account-workflows.tsx"))
      return { url: dialog, shortCircuit: true };
    return next(specifier, context);
  },
});
const { WorkflowDialog, workflowSteps } = await import("../src/features/agency/account-workflows");
const { RenewalDashboard } = await import("../src/features/agency/renewal-dashboard");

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
const dates = (where: { accountId?: string; date?: string }) => {
  const props = { listState, leaveSheet: { current: null }, book, session, navigate: nothing, open: nothing, saved: nothing, ...where };
  const screen = createElement(RenewalDashboard, props as unknown as Parameters<typeof RenewalDashboard>[0]);
  const provider = { book, setBook: nothing, session, children: screen };
  return [...renderToStaticMarkup(createElement(HistoryProvider, provider)).matchAll(/<time([^>]*)>([^<]*)<\/time>/g)]
    .map(([, attributes, text]) => [/class="rd-overdue"/.test(attributes), text]);
};
// The list: how late a passed step is, in red. A step still to come is just its date.
assert.deepEqual(dates({}), [
  [true, "2 days overdue"],
  [false, dateLabel(on(3))],
]);
// The sheet says the same for each market, until nothing on that date needs a renewal.
assert.deepEqual(dates({ accountId: account.id, date: on(20) }), [[true, "1 day overdue"]]);
assert.deepEqual(dates({ accountId: account.id, date: on(-5) }), [[false, dateLabel(on(-30))]]);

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
console.log("Late renewal dates are red until the renewal is finished, and the follow-ups window opens with spread dates.");
