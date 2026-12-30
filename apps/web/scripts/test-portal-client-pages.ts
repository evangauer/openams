import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  send,
  type PortalActions,
  type PortalIssuedCertificate,
  type PortalPolicy,
  type PortalRequest,
  type PortalSnapshot,
} from "../src/features/portal/api";
import { CertificatesPage } from "../src/features/portal/certificates-page";
import { ClientOverview, ClientRequests, PoliciesPage } from "../src/features/portal/client-pages";
import { byTermEnd, nextTermEnd, policyMatches } from "../src/features/portal/client-policies";
import { firstOffer, offerNote, requestFor } from "../src/features/portal/self-service-client";

const actions: PortalActions = {
  navigate() {}, create() {}, select() {}, changed: async () => {},
};
const data: PortalSnapshot = {
  agencyName: "Sample Agency",
  client: { name: "Alex Sample", email: "alex@client.example" },
  actor: null, accounts: [], policies: [], documents: [], requests: [], members: [], grants: [],
};
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

// The end of a term reads for what it is. A cancelled policy stopped before it.
const policy = (status: string, extra: Partial<PortalPolicy> = {}): PortalPolicy => ({
  id: status, accountId: "account", line: "General liability", number: `GL-${status}`,
  carrier: "Sample Mutual", effectiveDate: "2026-09-01", expirationDate: "2027-09-01",
  status, premiumCents: 0, billing: "agency", coverages: [], ...extra,
});
const policies = (...rows: PortalPolicy[]) =>
  text(renderToStaticMarkup(createElement(PoliciesPage, { data: { ...data, policies: rows }, actions })));
for (const status of ["active", "scheduled"])
  assert.match(policies(policy(status)), /Term ends Sep 1, 2027/);
const cancelled = policies(policy("cancelled"));
assert.match(cancelled, /Cancelled Term was to end Sep 1, 2027/);
assert.doesNotMatch(cancelled, /Term end(s|ed)/);
for (const status of ["expired", "nonrenewed"])
  assert.match(policies(policy(status)), /Term ended Sep 1, 2027/);
assert.match(
  policies(policy("active", { notice: { kind: "cancellation", date: "2027-01-15" } })),
  /Cancellation set for Jan 15, 2027/,
);
assert.match(policies(), /No policies to show yet/);

// Limit the overview after ordering. Count every term sharing the next date.
const term = (id: string, end: string, status = "active") =>
  policy(status, {
    id, number: `SAMPLE-${id}`, expirationDate: end,
    renewalPrompt: status === "active" ? true : undefined,
  });
const rows = [
  term("old", "2025-01-01", "expired"),
  term("future", "2028-09-01", "scheduled"),
  term("late", "2027-11-18"),
  term("one", "2027-02-13"),
  term("two", "2027-02-13"),
  term("past", "2026-09-01", "nonrenewed"),
];
assert.deepEqual(nextTermEnd(rows), { end: "2027-02-13", count: 2 });
assert.deepEqual(nextTermEnd(Array.from({ length: 6 }, (_, i) => term(String(i), "2027-03-01"))),
  { end: "2027-03-01", count: 6 });
assert.equal(nextTermEnd([]), null);
assert.equal(nextTermEnd([policy("active"), rows[1]]), null);
// A term with a visible successor still appears in the same date search.
assert.deepEqual(nextTermEnd([rows[3], { ...rows[4], renewalPrompt: undefined }]),
  { end: "2027-02-13", count: 2 });
assert.equal(nextTermEnd([rows[0], rows[5], policy("cancelled")]), null);
assert.deepEqual([...rows].sort(byTermEnd).map((p) => p.id),
  ["one", "two", "late", "future", "past", "old"]);
for (const query of ["February 2027", "2/13/27", "2027-02-13", "Feb 13, 2027"])
  assert.deepEqual(rows.filter(policyMatches(query)).map((p) => p.id), ["one", "two"]);
for (const query of ["sample-one", "SampleOne", "SAMPLE one"])
  assert.deepEqual(rows.filter(policyMatches(query)).map((p) => p.id), ["one"]);
const overview = (extra: Partial<PortalSnapshot>) =>
  text(renderToStaticMarkup(createElement(ClientOverview, { data: { ...data, ...extra }, actions })));
const home = overview({ policies: rows });
assert.match(home, /SAMPLE-one .*SAMPLE-two .*SAMPLE-late .*SAMPLE-future/);
assert.doesNotMatch(home, /SAMPLE-past|SAMPLE-old/);
const group = text(renderToStaticMarkup(createElement(PoliciesPage, {
  data: { ...data, policies: rows }, actions, initialEnd: "Feb 13, 2027",
})));
assert.match(group, /Matches 2 of 6 Current 2 Past 0/);
assert.match(group, /SAMPLE-one .*SAMPLE-two/);
assert.doesNotMatch(group, /SAMPLE-late|SAMPLE-future/);
assert.match(overview({ policies: [policy("active", { line: "Auto" })] }), /Request an ID card/);

// A shared cancellation comes before the original term end. Multiple notices
// occupy one prompt and still tell the client what is happening and when.
const cancelling = policy("active", { notice: { kind: "cancellation", date: "2027-01-10" } });
const nonrenewing = policy("active", { id: "nr", notice: { kind: "nonrenewal", date: "2027-09-01" } });
assert.equal(nextTermEnd([...rows, cancelling]), null);
assert.equal([rows[3], cancelling].sort(byTermEnd)[0], cancelling);
assert.equal(policyMatches("Jan 10, 2027")(cancelling), true);
assert.equal(policyMatches("Sep 1, 2027")(cancelling), false);
assert.match(overview({ policies: [cancelling] }), /Cancellation set for Jan 10, 2027/);
assert.match(overview({ policies: [nonrenewing, cancelling] }),
  /1 cancellation and 1 non-renewal First takes effect Jan 10, 2027/);

// A request can outlive the policy's visibility. Never infer a link from its title.
const request = (id: string, policyId: string | null, status: PortalRequest["status"]): PortalRequest => ({
  id, policyId, status, accountId: "account", clientName: "Alex Sample", kind: "message",
  title: `Request ${id}`, body: "Help with my policy", ownerId: null, version: 1,
  createdAt: "2026-12-01", updatedAt: "2026-12-01", messages: [],
});
const requests = [
  request("first", "one", "open"), request("second", "hidden", "waiting"),
  request("third", null, "waiting"),
];
const inbox = text(renderToStaticMarkup(createElement(ClientRequests, {
  data: { ...data, policies: rows, requests }, actions,
})));
assert.match(inbox, /Request second .*Request third .*Request first .*SAMPLE-one/);
assert.doesNotMatch(inbox, /hidden|SAMPLE-two/);
assert.match(overview({ requests }), /2 requests need your reply/);
assert.match(overview({ requests: [requests[1]] }), /Your reply is needed Request second/);

// Making one again starts from the one that says the same, or the only one with its coverage.
const offer = (id: string, coverage: string, holderName = "Original Holder LLC", unavailable = "") => ({
  id, accountId: "account", coverage, holderName,
  issuedAt: "2026-10-01T12:00:00.000Z", enabled: true, unavailable,
});
const auto = offer("auto", "Commercial auto");
const both = offer("both", "General liability, Commercial auto");
const before: PortalIssuedCertificate = {
  id: "copy", accountId: "account", documentId: "file", name: "Certificate.pdf",
  holderName: "Harbor Sample Landlord LLC",
  holderAddress: { line1: "1 Sample Plaza", line2: "", city: "Albany", state: "NY", postalCode: "12207" },
  coverage: "Commercial auto, General liability", issuedAt: "2026-11-02T12:00:00.000Z",
  coverageEnds: "2027-09-01", outdated: "",
};
assert.equal(firstOffer([auto, both], before), both, "the same coverage in another order");
const reworded = offer("reworded", both.coverage, "Pier Sample Trust");
assert.equal(firstOffer([both, reworded], { ...before, offerId: "reworded" }), reworded, "the same wording");
assert.equal(
  firstOffer([both, reworded], before), undefined,
  "two that say different things about the same coverage are the client's to choose",
);
assert.equal(firstOffer([auto, both], { ...before, offerId: "gone" }), both, "its own was withdrawn");
assert.equal(
  firstOffer([auto, both], { ...before, coverage: "Workers compensation" }), undefined,
  "other coverage is the client's to choose",
);
assert.equal(firstOffer([auto], before), auto, "nothing to choose between");
assert.equal(firstOffer([auto, both]), auto, "someone new");
assert.equal(firstOffer([]), undefined);
assert.equal(firstOffer([], before), undefined, "copies stopped while it was open");
assert.equal(offerNote(both, [auto, both]), "Reviewed by your agency Oct 1, 2026");
assert.equal(
  offerNote(reworded, [both, reworded]),
  "Worded like the one for Pier Sample Trust, reviewed Oct 1, 2026",
  "the same coverage twice says who each was first made for",
);

// Asking the team instead keeps whatever was typed.
const blank = { holderName: "", line1: "", line2: "", city: "", state: "", postalCode: "" };
assert.deepEqual(requestFor(blank), { kind: "certificate", holder: undefined });
assert.deepEqual(requestFor({ ...blank, holderName: "New Sample Landlord" }).holder, {
  holderName: "New Sample Landlord",
  holderAddress: { line1: "", line2: "", city: "", state: "", postalCode: "" },
});
assert.equal(requestFor({ ...blank, city: "Albany" }).holder?.holderAddress.city, "Albany");

// The page offers to issue only what can be issued now; the rest goes to the team.
const certificates = (extra: Partial<PortalSnapshot>) =>
  text(renderToStaticMarkup(createElement(CertificatesPage, { data: { ...data, ...extra }, actions })));
const ready = certificates({ certificates: [both], issuedCertificates: [before] });
assert.match(ready, /Get a certificate/);
assert.match(ready, /Harbor Sample Landlord LLC .*Shows coverage to Sep 1, 2027/);
assert.match(ready, /Make a new one/);
for (const offers of [undefined, [], [{ ...both, unavailable: "A policy on it changed." }]]) {
  const asking = certificates({ certificates: offers, issuedCertificates: [before] });
  assert.match(asking, /Request a certificate/);
  assert.match(asking, /Request a new one/);
  assert.doesNotMatch(asking, /Get a certificate|ready to send right away/);
}
const outdated = certificates({
  certificates: [both],
  issuedCertificates: [{ ...before, outdated: "A policy on it was cancelled." }],
});
assert.match(outdated, /A policy on it was cancelled\./);
assert.doesNotMatch(outdated, /Shows coverage to/);
assert.match(certificates({}), /No certificates yet/);

// An iPhone would open the PDF over the portal, so there its own menu sends or saves it.
assert.match(ready, /Download/);
const phone = {
  userAgent: "iPhone", maxTouchPoints: 5, canShare: () => true, share: async () => {},
};
Object.defineProperty(globalThis, "navigator", { configurable: true, value: phone });
const onPhone = certificates({ certificates: [both], issuedCertificates: [before] });
assert.match(onPhone, /Send or save/);
assert.doesNotMatch(onPhone, /Download/);
// Closing that menu, or tapping again while it opens, leaves the portal where it is.
let opened = 0;
globalThis.document = { createElement: () => ({ click: () => opened++ }) } as never;
globalThis.fetch = async () => new Response("%PDF-1.7");
for (const [name, times] of [["AbortError", 0], ["InvalidStateError", 0], ["NotAllowedError", 1]] as const) {
  opened = 0;
  phone.share = () => Promise.reject(new DOMException("", name));
  await send("file", "Certificate.pdf");
  assert.equal(opened, times, name);
}

console.log("Client portal pages say what a term's end means and keep a certificate's coverage and holder.");
