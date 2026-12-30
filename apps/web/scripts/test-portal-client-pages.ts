import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  send,
  type PortalActions,
  type PortalIssuedCertificate,
  type PortalPolicy,
  type PortalSnapshot,
} from "../src/features/portal/api";
import { CertificatesPage } from "../src/features/portal/certificates-page";
import { PoliciesPage } from "../src/features/portal/client-pages";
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
