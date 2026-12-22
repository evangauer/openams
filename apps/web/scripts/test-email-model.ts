import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerHooks } from "node:module";
import {
  AMS_EMAIL_STARTERS,
  emailBlanks,
  type AmsOutgoingMessage,
} from "@openams/contracts";
import {
  addAddress,
  applyTemplate,
  attachedAs,
  emailProblem,
  emailState,
  parseAddresses,
  sentEmail,
  startingFields,
  submissionAddress,
  suggestedRecipients,
  templateValues,
} from "../src/features/agency/email-model";
import type { AmsRecord, Book } from "../src/features/agency/model";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css")
      ? { format: "module", source: "", shortCircuit: true }
      : next(url, context);
  },
});

const record = (kind: string, id: string, data: object, extra = {}) =>
  ({ id, kind, version: "v", createdAt: "2026-11-01T00:00:00Z", archivedAt: null, data, ...extra }) as never;
const account = record("accounts", "a1", {
  name: "Fictional Workshop",
  consolidatedAccountIds: [],
}) as AmsRecord<"accounts">;
const book = {
  accounts: [account],
  contacts: [
    record("contacts", "c1", { accountId: "a1", name: "Second Person", email: "second@example.test", primary: false }),
    record("contacts", "c2", { accountId: "a1", name: "Main Person", email: "main@example.test", primary: true }),
    record("contacts", "c3", { accountId: "a1", name: "No Address", email: "", primary: false }),
    record("contacts", "c4", { accountId: "other", name: "Someone Else", email: "else@example.test", primary: true }),
  ],
  policies: [
    record("policies", "p1", {
      accountId: "a1", number: "FICTIONAL-1", line: "General liability", carrier: "Example Mutual",
      carrierId: null, effectiveDate: "2026-01-01", expirationDate: "2027-01-01",
    }),
  ],
  carriers: [
    record("carriers", "m1", {
      name: "Example Mutual Insurance", aliases: ["Example Mutual"], submissionEmail: "submit@example.test",
      contacts: [{ id: "u", name: "Fictional Underwriter", email: "underwriter@example.test" }],
    }),
  ],
} as Book;
const session = {
  actor: { tenantId: "t", userId: "u", role: "member", name: "Fictional Member" },
  workspaceName: "Fictional Agency",
} as const;

// Recipients come only from this account and the chosen policy's market.
assert.deepEqual(
  suggestedRecipients(book, account, "").map((r) => r.email),
  ["main@example.test", "second@example.test"],
);
assert.deepEqual(
  suggestedRecipients(book, account, "p1").map((r) => r.email),
  ["main@example.test", "second@example.test", "submit@example.test", "underwriter@example.test"],
);
assert.deepEqual(parseAddresses("Main <main@example.test>; second@example.test, MAIN@example.test, nobody"), {
  addresses: ["main@example.test", "second@example.test"],
  invalid: ["nobody"],
});
assert.equal(addAddress("main@example.test,", "second@example.test"), "main@example.test, second@example.test");
assert.equal(addAddress("Main@example.test", "main@example.test"), "Main@example.test");

// Every starter fills completely from a policy, except what only a person can write.
for (const starter of AMS_EMAIL_STARTERS) {
  const filled = applyTemplate(starter, templateValues(book, account, session, "p1"), "");
  assert.deepEqual(
    emailBlanks(filled.subject + filled.body),
    starter.id === "starter_information" ? ["{{what is needed}}"] : [],
    starter.id,
  );
  const signed = applyTemplate(starter, templateValues(book, account, session, "p1"), "Regards $& M");
  assert.ok(signed.body.endsWith("Regards $& M"), "The signature is kept as typed");
  assert.ok(!signed.body.includes("Fictional Agency"), "One sign-off, not two");
}
const renewal = AMS_EMAIL_STARTERS.find((s) => s.id === "starter_renewal")!;
const unfilled = applyTemplate(renewal, templateValues(book, account, session, ""), "");
const fields = { ...startingFields({ to: "main@example.test" }, ""), ...unfilled };
assert.match(emailProblem(fields)!, /\{\{policy\}\}/, "A missing policy blocks sending");

// Replies.
const email = (data: object) =>
  record("correspondence", "e1", {
    accountId: "a1", policyId: "p1", subject: "Question", from: "Main Person <main@example.test>",
    to: "member@agency.example.test", direction: "inbound", ...data,
  }) as AmsRecord<"correspondence">;
const reply = startingFields({ replyTo: email({}) }, "Member");
assert.deepEqual(
  [reply.to, reply.subject, reply.policyId, reply.replyToId, reply.body],
  ["main@example.test", "Re: Question", "p1", "e1", "\n\nMember"],
);
assert.equal(startingFields({ replyTo: email({ subject: "RE: Question" }) }, "").subject, "RE: Question");
assert.equal(
  startingFields({ replyTo: email({ direction: "outbound", to: "main@example.test, second@example.test" }) }, "").to,
  "main@example.test, second@example.test",
);

// Wording another screen prepared, with the signature under it.
const prepared = startingFields(
  { to: "submit@example.test", policyId: "p1", documentId: "d1", subject: "Loss run request", body: "Please send them." },
  "Member",
);
assert.deepEqual(
  [prepared.to, prepared.policyId, prepared.subject, prepared.body, prepared.documentIds],
  ["submit@example.test", "p1", "Loss run request", "Please send them.\n\nMember", ["d1"]],
);
assert.equal(startingFields({ body: "Only this." }, "").body, "Only this.");
// A carrier that no policy names yet, found under any of its names.
assert.deepEqual(
  suggestedRecipients(book, account, "", "example mutual").map((r) => r.email),
  ["main@example.test", "second@example.test", "submit@example.test", "underwriter@example.test"],
);
assert.equal(submissionAddress(book, "Example Mutual"), "submit@example.test");
assert.equal(submissionAddress(book, "Nobody Mutual"), "");
// What the record it was written for says about it, on the agency's calendar day.
const gone = sentEmail(
  email({ direction: "outbound", subject: "Bind request", to: "Desk <desk@example.test>, two@example.test", messageAt: "2027-01-06T03:30:00.000Z" }),
  "America/New_York",
);
assert.deepEqual(gone, {
  id: "e1",
  at: "2027-01-06T03:30:00.000Z",
  on: "2027-01-05",
  to: "desk@example.test, two@example.test",
  reference: "Email “Bind request”, Jan 5, 2027",
});

// Only a confirmed email may be called sent, and no state claims delivery.
const message = (patch: Partial<AmsOutgoingMessage>): AmsOutgoingMessage => ({
  id: "m", revision: 1, accountId: "a1", policyId: null, replyToId: null, to: ["main@example.test"], cc: [],
  subject: "Question", body: "Hello", documentIds: [], followUpDate: null, status: "draft",
  updatedAt: "2026-11-01T00:00:00Z", from: "member@agency.example.test", attemptedAt: null,
  sentConfirmedBy: null, correspondenceId: null, followUpTaskId: null, error: null, ...patch,
});
for (const status of ["draft", "sending", "uncertain", "discarded"] as const) {
  assert.notEqual(emailState(message({ status })).label, "Sent", status);
  assert.notEqual(emailState(message({ status })).tone, "done", status);
}
assert.match(emailState(message({ status: "uncertain" })).detail, /may or may not have gone/);
const accepted = emailState(message({ status: "sent", sentConfirmedBy: "provider" }));
assert.match(accepted.detail, /accepted this email.*does not prove delivery/);
assert.doesNotMatch(
  emailState(message({ status: "sent", sentConfirmedBy: "author" })).detail,
  /provider accepted/,
);

const { EmailOutcome } = await import("../src/features/agency/email-composer");
const html = (patch: Partial<AmsOutgoingMessage>) =>
  renderToStaticMarkup(
    createElement(EmailOutcome, { message: message(patch), changed: () => {}, saved: () => {} }),
  );
assert.match(html({ status: "uncertain" }), /It is in my Sent folder.*It was not sent/);
assert.doesNotMatch(html({ status: "uncertain" }), /Send again|Retry/i, "No way to resend an unconfirmed email");
assert.match(
  html({ status: "sent", error: { code: "x", message: "Storage paused." } }),
  /This email was sent\. Storage paused\..*File it again/,
);
assert.deepEqual(attachedAs({ name: "IMG_2041.HEIC" }), {
  name: "IMG_2041.jpg",
  note: "JPEG copy of IMG_2041.HEIC",
});
assert.deepEqual(attachedAs({ name: "terms.pdf" }), { name: "terms.pdf", note: "" });
console.log(
  "Email from the record: recipients, templates, replies and signatures come from the account, and no state claims more than is known.",
);
