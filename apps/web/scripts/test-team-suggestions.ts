import assert from "node:assert/strict";
import {
  AMS_KINDS,
  AMS_FINANCIAL_KINDS,
  AMS_SUGGESTION_AREAS,
  AMS_SUGGESTION_STATUSES,
  amsCanRead,
  amsCanWrite,
  type AmsRole,
} from "@openams/contracts";
import { ROLE_GUIDE } from "../src/features/agency/roles";
import { canAssignRole } from "../src/features/agency/identity-model";
import {
  AREA_LABELS,
  feedbackDraft,
  OPENAMS_ISSUES_URL,
  STATUS_LABELS,
  invitationLink,
  invitationMessage,
  shareUrl,
} from "../src/features/agency/team-suggestions-model";

const roles: AmsRole[] = ["admin", "manager", "member", "accountant", "viewer"];
const nonFinancial = AMS_KINDS.filter(
  (kind) =>
    !AMS_FINANCIAL_KINDS.includes(kind) &&
    kind !== "workspace" &&
    kind !== "suggestions" &&
    kind !== "certificatetemplates" &&
    kind !== "applicationtemplates" &&
    kind !== "carrierwork" &&
    kind !== "carrierchanges" &&
    kind !== "downloadreviews" &&
    kind !== "forms",
);

// The role guide must describe what the permission rules actually allow.
for (const role of roles) assert.ok(ROLE_GUIDE[role], `${role} has a guide entry`);
const writesFinancials = (role: AmsRole) =>
  AMS_FINANCIAL_KINDS.every((kind) => amsCanWrite(role, kind));
const readsFinancials = (role: AmsRole) =>
  AMS_FINANCIAL_KINDS.every((kind) => amsCanRead(role, kind));
assert.ok(writesFinancials("admin") && writesFinancials("manager"), "admins and managers work financials");
assert.ok(amsCanWrite("admin", "workspace") && amsCanWrite("manager", "workspace"), "both change setup");
assert.ok(!amsCanWrite("member", "workspace") && !amsCanWrite("accountant", "workspace"));
assert.ok(!readsFinancials("member") && !readsFinancials("viewer"), "members and viewers do not see financials");
assert.ok(writesFinancials("accountant") && readsFinancials("accountant"));
assert.ok(
  AMS_KINDS.every((kind) => amsCanRead("accountant", kind) === !["downloadreviews","carrierchanges","carrierwork"].includes(kind)),
  "accountants can read the book except restricted carrier download evidence",
);
for (const role of roles) {
  for (const kind of ["downloadreviews", "carrierchanges", "carrierwork"] as const) {
    assert.equal(amsCanRead(role, kind), role === "admin" || role === "manager");
    assert.equal(amsCanWrite(role, kind), false, "only the verified review workflow can save evidence");
  }
}
for (const kind of ["accounts", "policies", "renewals"] as const)
  assert.ok(!amsCanWrite("accountant", kind), `accountants cannot change ${kind}`);
for (const kind of ["notes", "tasks", "documents"] as const)
  assert.ok(amsCanWrite("accountant", kind), `accountants add ${kind}`);
assert.ok(nonFinancial.every((kind) => amsCanWrite("member", kind) || kind === "policychanges" || kind === "reminders" || kind === "correspondence"));
assert.ok(nonFinancial.every((kind) => !amsCanWrite("viewer", kind)), "viewers change no records");
assert.ok(roles.every((role) => amsCanWrite(role, "suggestions")), "everyone may suggest");
// Hosted forms: what the agency shows the public is set up by administrators and managers;
// the people who work accounts file what clients send.
assert.ok(amsCanWrite("admin", "forms") && amsCanWrite("manager", "forms"));
for (const role of ["member", "accountant", "viewer"] as const)
  assert.ok(!amsCanWrite(role, "forms"), `${role} does not publish forms`);
assert.ok(amsCanWrite("member", "formsubmissions"), "members file form submissions");
assert.ok(!amsCanWrite("accountant", "formsubmissions") && !amsCanWrite("viewer", "formsubmissions"));
assert.ok(roles.every((role) => amsCanRead(role, "forms") && amsCanRead(role, "formsubmissions")));
// Team management claims.
assert.ok(roles.every((role) => canAssignRole("admin", role)), "administrators invite anyone");
assert.ok(!canAssignRole("manager", "admin") && canAssignRole("manager", "member"));
assert.ok(!canAssignRole("member", "viewer"), "members do not manage the team");

// Inviting someone never claims OpenAMS sent an email.
const link = invitationLink("https://agency.example.test", "AbCdEfGhIjKlMnOpQrStUvWx", "a".repeat(43));
// The secret rides after "#", so it never reaches a server or a Referer.
assert.equal(link, `https://agency.example.test/join#i=AbCdEfGhIjKlMnOpQrStUvWx&t=${"a".repeat(43)}`);
const message = invitationMessage(
  { email: "casey@harbor.example.test", role: "viewer", expiresAt: "2026-01-22T12:00:00.000Z" },
  "Harbor Agency",
  link,
);
assert.match(message, /Harbor Agency/);
assert.match(message, /casey@harbor\.example\.test/);
assert.match(message, /as viewer/);
assert.ok(message.includes(link));
assert.doesNotMatch(message, /we (have )?(sent|emailed)/i);

// Sharing opens a reviewed, pre-filled issue on the project and nothing else.
const url = new URL(
  shareUrl({
    title: "Send renewal reminder letters in bulk & more",
    detail: "Line one\nLine two",
    area: "renewals",
  }),
);
assert.equal(`${url.origin}${url.pathname}`, OPENAMS_ISSUES_URL);
assert.equal(url.searchParams.get("template"), "workflow_request.md");
assert.equal(url.searchParams.get("title"), "Send renewal reminder letters in bulk & more");
assert.match(url.searchParams.get("body") ?? "", /Line one\nLine two/);
assert.match(url.searchParams.get("body") ?? "", /fictional examples/);
for (const area of AMS_SUGGESTION_AREAS) assert.ok(AREA_LABELS[area], `${area} has a label`);
for (const status of AMS_SUGGESTION_STATUSES) assert.ok(STATUS_LABELS[status], `${status} has a label`);

console.log(
  "PASS team and suggestions: role guide matches permissions, invitations and sharing stay honest.",
);

const privateIdea = {
  area: "tasks" as const, title: "Task dates", detail: "Show due dates.",
  response: "Internal discussion", votes: ["internal-id"], createdBy: "staff",
};
assert.equal(feedbackDraft([privateIdea, { ...privateIdea, title: "Task files", detail: "" }]),
  "[Tasks and follow-ups] Task dates\nShow due dates.\n\n[Tasks and follow-ups] Task files");
