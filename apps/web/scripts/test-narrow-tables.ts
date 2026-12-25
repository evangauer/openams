// Tables on a phone: nothing is left to be reached by scrolling sideways. Every table either
// has a narrow layout of its own or is marked data-narrow, which folds it below 640 pixels
// (themes/portal.css). Wide screens keep their tables as they were.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AmsInvoiceSchema } from "@openams/contracts";
import type { AgencySession, AmsRecord, Book } from "../src/features/agency/model";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { AgencyBillReport } = await import("../src/features/agency/agency-bill-report");

const features = new URL("../src/features/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, features), "utf8");
const screens = (["agency", "portal"] as const).flatMap((folder) =>
  (readdirSync(new URL(folder + "/", features), { recursive: true }) as string[])
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `${folder}/${name}`),
).sort();

// 1. Every table is accounted for. A new one needs data-narrow or a layout of its own listed here.
const own: Record<string, [tables: number, layout: string]> = {
  "agency/workspace.tsx": [1, "record lists become cards (.agency-records)"],
  "agency/account-directory.tsx": [1, "the account list becomes cards (.agency-records)"],
  "agency/themes/portal-parts.tsx": [1, "My day's work rows become cards (.portal-rows)"],
  "agency/binding-review.tsx": [1, "three fixed columns whose text wraps (.bind-table)"],
  "agency/import-mapping-view.tsx": [1, "two columns: a label and an amount"],
};
const marked: string[] = [];
for (const path of screens) {
  const source = read(path);
  const tables = [...source.matchAll(/<table\b[^>]*>/g)];
  const plain = tables.filter(([tag]) => !tag.includes("data-narrow"));
  assert.equal(
    plain.length,
    own[path]?.[0] ?? 0,
    `${path}: a table without data-narrow needs a phone layout of its own, listed in this program`,
  );
  for (const table of tables)
    if (table[0].includes("data-narrow")) marked.push(source.slice(table.index, source.indexOf("</table>", table.index)));
}
for (const path of Object.keys(own)) assert.ok(screens.includes(path), `${path} is listed but no longer exists`);
const folded = (layout: string) => marked.filter((table) => new RegExp(`data-narrow=[^>]*"${layout}"`).test(table));
assert.equal(folded("columns").length, 5, "figures tables: ledger, pipeline (2), migration (2)");
assert.equal(folded("stack").length, 19, "record tables: renewal dashboard, agency bill, an account's policies, a policy's coverages, to invoice, the books (2), producer pay (5) and the staff portal's seven");
assert.equal(folded("columns").length + folded("stack").length, marked.length, "data-narrow is columns or stack");

// 2. A stacked cell is labelled with a heading of its own table, so the two cannot drift apart.
const quoted = (text: string) => [...text.matchAll(/"([^"]+)"/g)].map((found) => found[1]);
for (const table of folded("stack")) {
  const head = table.slice(0, table.indexOf("</thead>"));
  const headings = new Set([
    ...[...head.matchAll(/<th[^>]*>\s*([^<{}]+?)\s*<\/th>/g)].map((found) => found[1]),
    ...[...head.matchAll(/<th[^>]*>\s*\{([^}]*)\}\s*<\/th>/g)].flatMap((found) => quoted(found[1])),
  ]);
  const labels = [...table.matchAll(/data-label=(?:"([^"]+)"|\{([^}]*)\})/g)];
  assert.ok(labels.length, "a stacked table labels its cells");
  for (const [, text, expression] of labels)
    for (const label of text ? [text] : quoted(expression))
      assert.ok(headings.has(label), `"${label}" is not a heading of its table (${[...headings].join(", ")})`);
}
// Rendered: every cell after the first carries its own column's heading, in order.
const invoice = {
  kind: "invoices",
  id: "invoice",
  data: AmsInvoiceSchema.parse({
    accountId: "client",
    policyId: "policy",
    number: "DEMO-1",
    issueDate: "2026-12-02",
    dueDate: "2026-12-20",
    status: "posted",
    commissionCents: 900,
    paidCents: 0,
    carrierPaidCents: 0,
    lines: [{ type: "premium", description: "Premium", amountCents: 9000 }],
  }),
} as AmsRecord<"invoices">;
const book: Book = {
  accounts: [{ id: "client", data: { name: "Fictional Studio" } } as AmsRecord<"accounts">],
  policies: [
    { id: "policy", data: { number: "TERM-1", carrier: "Example Mutual", billing: "agency", accountId: "client" } } as AmsRecord<"policies">,
  ],
  invoices: [invoice],
  payments: [],
  journals: [],
};
const session = { timeZone: "America/Chicago", actor: { role: "accountant" }, members: [] } as unknown as AgencySession;
const bill = renderToStaticMarkup(
  createElement(AgencyBillReport, { book, session, navigate: () => {}, openRecord: () => {} }),
).match(/<table data-narrow="stack">.*?<\/table>/s)?.[0] ?? "";
const headings = [...bill.matchAll(/<th>(.*?)<\/th>/g)].map((found) => found[1]);
assert.deepEqual(headings, ["Invoice / client due", "Account / policy", "Client balance", "Carrier payable", "Taxes / for operating", "Source checks", "Payments"]);
const cells = [...(bill.match(/<tbody><tr>(.*?)<\/tr>/s)?.[1] ?? "").matchAll(/<td(?: data-label="([^"]*)")?>/g)].map((found) => found[1]);
assert.deepEqual(cells, [undefined, ...headings.slice(1)]);

// 3. Styles. The folding lives only below 640 pixels.
/** Top-level blocks: [prelude, body]. */
function blocks(text: string) {
  const found: [string, string][] = [];
  let depth = 0, start = 0, open = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "{" && depth++ === 0) open = index;
    else if (text[index] === "}" && --depth === 0) {
      found.push([text.slice(start, open).replace(/\/\*[\s\S]*?\*\//g, "").trim(), text.slice(open + 1, index)]);
      start = index + 1;
    }
  }
  return found;
}
/** Every rule, in or out of a media query: [selector, declarations, media query or ""]. */
const selectors = (prelude: string) => prelude.split(/,(?![^(]*\))/).map((selector) => selector.trim());
const rules = (text: string) =>
  blocks(text).flatMap(([prelude, body]): [string, string, string][] =>
    prelude.startsWith("@media")
      ? blocks(body).flatMap(([inner, declarations]) => selectors(inner).map((selector): [string, string, string] => [selector, declarations, prelude]))
      : prelude.startsWith("@")
        ? []
        : selectors(prelude).map((selector): [string, string, string] => [selector, body, ""]),
  );
const theme = read("agency/themes/portal.css");
const phone = "@media (max-width: 640px)";
const between = "@media (min-width: 641px) and (max-width: 1100px)";
const styled = rules(theme).filter(([selector]) => selector.includes("data-narrow"));
const narrow = styled.filter(([, , media]) => media === phone);
// Above a phone a marked table stays a table. All it may do is wrap its text, and in the
// staff portal tighten its cells beside the sidebar, so that it fits its box.
const wide = styled.filter(([, , media]) => media !== phone);
for (const [selector, body, media] of wide) {
  assert.ok(media === "" || media === between, `${selector}: ${media}`);
  assert.doesNotMatch(body, /display|grid|flex|content:/, `${selector} keeps the table layout above a phone`);
  if (media === between) assert.ok(selector.includes(".cp-table[data-narrow]"), selector);
}
assert.deepEqual(
  wide.filter(([, , media]) => !media).map(([selector, body]) => [selector.split(" ").pop(), body.trim()]),
  [["table[data-narrow]", "white-space: normal;"]],
);
const declared = (ending: string) => narrow.filter(([selector]) => selector.endsWith(ending)).map(([, body]) => body).join("\n");
// Figures: one shared set of columns, sized so that a number is never split, under the row's name.
assert.match(declared('table[data-narrow="columns"]'), /display:\s*grid/);
assert.match(declared('table[data-narrow="columns"]'), /grid-template-columns:\s*repeat\(var\(--narrow-figures, 3\), minmax\(min-content, 1fr\)\)/);
for (const [cellsInRow, figures] of [[3, 2], [5, 4], [6, 5]])
  assert.match(declared(`table[data-narrow="columns"]:has(> thead > tr > :nth-child(${cellsInRow}):last-child)`), new RegExp(`--narrow-figures:\\s*${figures};`));
assert.match(declared('table[data-narrow="columns"] > * > tr'), /grid-template-columns:\s*subgrid/);
assert.match(declared('table[data-narrow="columns"] > * > tr > :first-child'), /grid-column:\s*1 \/ -1/);
// Records: the headings leave the top and come back beside each value.
assert.match(declared('table[data-narrow="stack"] > thead'), /display:\s*none/);
assert.match(declared("td[data-label]::before"), /content:\s*attr\(data-label\)/);

// A rule only applies if no stronger one overrides it. Twice the theme's row-card cells have
// outranked a screen's own table: compare the selectors' weights instead of trusting the order.
/** [classes, attributes and pseudo-classes; elements]. :is(), :not() and :has() weigh as their heaviest argument. */
function weight(selector: string): [number, number] {
  let classes = 0, elements = 0, rest = selector;
  for (let found; (found = /:(is|not|has|where)\(([^()]*)\)/.exec(rest)); ) {
    const heaviest = found[2].split(",").map(weight).reduce((a, b) => (outranks(b, a) ? b : a), [0, 0]);
    if (found[1] !== "where") [classes, elements] = [classes + heaviest[0], elements + heaviest[1]];
    rest = rest.slice(0, found.index) + rest.slice(found.index + found[0].length);
  }
  const count = (pattern: RegExp) => {
    const before = rest.length;
    let matches = 0;
    rest = rest.replace(pattern, () => (matches++, ""));
    return before === rest.length ? 0 : matches;
  };
  classes += count(/\[[^\]]*\]/g);
  elements += count(/::[\w-]+/g);
  classes += count(/:[\w-]+(?:\([^()]*\))?/g) + count(/\.[\w-]+/g);
  elements += count(/[a-z][\w-]*/gi);
  return [classes, elements];
}
function outranks(a: [number, number], b: [number, number]) {
  return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
}
assert.deepEqual(weight('html:is([data-theme="portal"], [data-theme="brand"]) .agency-app td:first-child'), [3, 2]);
assert.deepEqual(weight(".cp-phone-requests :is(th, td):nth-child(n + 3):nth-last-child(n + 2)"), [3, 1]);

/** Cell rules that reach the marked tables: the theme's row cards, panels, coverage and the portal's. */
const sheets = ["agency/workspace.css", "agency/account-workspace.css", "agency/themes/portal.css", "agency/themes/brand.css", "portal/portal.css"];
const cellRules = sheets.flatMap((sheet) =>
  rules(read(sheet))
    .filter(([selector]) => !selector.includes("data-narrow"))
    .filter(([selector]) => /(?:^|[\s>])t[hd](?![\w-])\S*$/.test(selector))
    .filter(([selector]) => /\.(?:agency-app|agency-dialog|agency-panel|account-coverage-table|cp-table)(?![\w-])/.test(selector))
    .map(([selector]) => selector),
);
assert.ok(cellRules.length > 20, "the theme's cell rules were found");
const reset = narrow.find(([selector]) => selector.endsWith("table[data-narrow] > * > tr > :is(th, td)"));
assert.ok(reset, "a folded table's cells start from a clean slate");
for (const declaration of [/padding:\s*0;/, /border-radius:\s*0;/, /background:\s*none;/, /box-shadow:\s*none;/, /min-width:\s*0;/, /white-space:\s*normal;/])
  assert.match(reset[1], declaration);
for (const selector of cellRules)
  assert.ok(outranks(weight(reset[0]), weight(selector)), `on a phone "${selector}" would override a folded table's cells`);
const tightened = wide.filter(([selector, , media]) => media === between && /t[hd]\S*\)?$/.test(selector));
assert.equal(tightened.length, 2, "the staff portal's cells and its first column tighten");
for (const [mine] of tightened)
  for (const selector of cellRules.filter((other) => other.includes(".cp-table") || /\.agency-app t[hd](?![\w-])\S*$/.test(other)))
    assert.ok(outranks(weight(mine), weight(selector)), `"${selector}" would override the staff portal's tightened cells`);

// The pipeline report's tables are plain, not row cards: its rules must outrank the theme's on wide screens.
const pipeline = rules(read("agency/pipeline-report.css")).filter(([, , media]) => media === "@media (min-width: 641px)");
const plain = pipeline.find(([selector, body]) => selector.endsWith(":is(th, td)") && /background:\s*none/.test(body));
assert.ok(plain, "the pipeline report clears the theme's cell backgrounds");
for (const declaration of [/border-radius:\s*0;/, /box-shadow:\s*none;/, /padding:\s*9px 0 9px 12px;/]) assert.match(plain[1], declaration);
const themeCells = cellRules.filter((selector) => /\.agency-app t[hd](?![\w-])\S*$/.test(selector));
assert.ok(themeCells.length >= 6, "the theme's row-card cell rules were found");
for (const selector of themeCells)
  assert.ok(outranks(weight(plain[0]), weight(selector)), `"${selector}" would override the pipeline report's cells`);
const plainTable = pipeline.find(([selector, body]) => selector.endsWith(" table") && /border-collapse:\s*collapse/.test(body));
assert.ok(plainTable, "the pipeline report's tables have no gaps between rows");
for (const [selector] of rules(theme).filter(([selector, body, media]) => !media && /\.agency-app table\b/.test(selector) && /border-spacing/.test(body)))
  assert.ok(outranks(weight(plainTable[0]), weight(selector)), `"${selector}" would space out the pipeline report's rows`);

// The two lists with layouts of their own also fit between a phone and a wide desktop: My day's
// rows wrap beside the sidebar, and on a laptop the account list wraps coverage and the next step
// so that "Open account" is not pushed out of view.
const everyRule = rules(theme);
const within = (media: string, ending: string) =>
  everyRule.filter(([selector, , query]) => query === media && selector.endsWith(ending)).map(([, body]) => body).join("\n");
assert.match(within(between, ".portal-rows td"), /white-space:\s*normal/);
assert.match(within(between, ".portal-rows td:nth-last-child(-n + 2)"), /white-space:\s*nowrap/);
const laptop = "@media (min-width: 1101px) and (max-width: 1440px)";
assert.match(within(laptop, ".account-directory td:nth-last-child(5)"), /white-space:\s*normal/);
for (const declaration of [/-webkit-line-clamp:\s*2/, /white-space:\s*normal/])
  assert.match(within(laptop, ".account-directory .account-directory-next strong"), declaration);
// Stated after the wide rule it relaxes, which has the same weight.
const wideRule = theme.indexOf("@media (min-width: 1101px) {");
assert.ok(wideRule > 0 && wideRule < theme.indexOf(laptop), "the laptop range follows the wide rule it relaxes");

console.log(`Narrow tables: ${marked.length} tables fold below 640 pixels, ${Object.keys(own).length} have their own layout, and the theme cannot override either.`);
