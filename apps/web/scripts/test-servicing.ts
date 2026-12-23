import assert from "node:assert/strict";
import {
  AmsAccountSchema,
  AmsClaimSchema,
  AmsOpportunitySchema,
  AmsPolicySchema,
  AmsPolicyServiceSchema,
  AmsRenewalSchema,
  AmsServiceProgressSchema,
  AmsServiceSchema,
  type AmsMember,
  type AmsRecord,
} from "@openams/contracts";
import { dateLabel, type Book } from "../src/features/agency/model";
import { closingNotes, policiesSeen, renewalCases, renewalResult, withoutExpiring } from "../src/features/agency/renewal-model";
import {
  deliveryHolds,
  eligibleCopies,
  expiringTogether,
  renewalBrief,
  reviewDate,
  serviceBook,
  serviceDraft,
  servicingData,
  type Work,
} from "../src/features/agency/servicing-model";

const day = "2027-01-10";
const version = "b".repeat(64);
const primary = {
  id: "primary",
  data: AmsAccountSchema.parse({
    name: "Fixture Workshop",
    consolidatedAccountIds: ["former"],
    serviceOwnerId: "csr",
    notes: "Private correspondence",
  }),
} as AmsRecord<"accounts">;
const previous = {
  id: "former",
  archivedAt: day,
  data: { consolidation: { targetId: primary.id } },
} as AmsRecord<"accounts">;
const members = ["csr", "producer"].map((id) => ({
  id,
  role: "member",
  active: true,
})) as AmsMember[];
const policy = {
  id: "issued",
  version,
  data: AmsPolicySchema.parse({
    accountId: "former",
    producerId: "producer",
    status: "active",
    number: "FX-03",
    line: "Equipment",
    carrier: "Example Equipment",
    effectiveDate: "2026-03-01",
    expirationDate: "2027-03-01",
    premiumCents: 120500,
    exposureIds: ["lathe"],
    coverages: [
      {
        name: "Tools",
        limit: "$25,000",
        deductible: "$500",
        notes: "Private notes",
      },
    ],
  }),
} as AmsRecord<"policies">;
const win = {
  data: AmsOpportunitySchema.parse({
    policyId: policy.id,
    accountId: primary.id,
    closedAt: "2027-01-10T02:00:00.000Z",
    stage: "won",
    targetYear: 2027,
    line: "Equipment",
    title: "Workshop renewal",
    producerId: "producer",
  }),
} as AmsRecord<"opportunities">;
const base: Book = {
  accounts: [primary],
  archivedAccounts: [previous],
  policies: [
    policy,
    { ...policy, id: "removed", archivedAt: day },
    { ...policy, id: "draft", data: { ...policy.data, status: "draft" } },
  ],
  opportunities: [win],
};
const handoff = serviceBook(base, members, day, "America/New_York");
assert.equal(handoff.terms.size, 1);
const term = handoff.terms.get(policy.id)!;
assert.equal(term.account.id, primary.id);
assert.equal(term.ownerId, "csr");
assert.deepEqual(
  handoff.rows.map((r) => [r.kind, r.due]),
  [
    ["renewal", "2026-12-01"],
    ["handoff", "2027-01-09"],
  ],
);
assert.equal(reviewDate(policy, day), day);
for (const inactive of [{ active: false }, { role: "viewer" as const }]) {
  const team = [{ ...members[0], ...inactive }, members[1]];
  assert.equal(
    serviceBook(base, team, day).terms.get(policy.id)?.ownerId,
    "producer",
  );
}
const delivery = {
  id: "delivery",
  version,
  data: AmsServiceSchema.parse({
    title: "Policy delivery",
    type: "document",
    policyId: policy.id,
    accountId: "former",
    dueDate: day,
    ownerId: "csr",
    postBind: {
      kind: "delivery",
      openedRevision: 2,
      nextAction: "Review copy",
      blockingIds: ["hold"],
    },
  }),
} as Work;
const hold = {
  ...delivery,
  id: "hold",
  data: {
    ...delivery.data,
    title: "Signed schedule",
    postBind: {
      kind: "requirement",
      openedRevision: 2,
      nextAction: "Review",
      blocksId: delivery.id,
    },
  },
} as Work;
assert.deepEqual(deliveryHolds(delivery, [hold]), ["Signed schedule"]);
assert.deepEqual(deliveryHolds(delivery, []), ["Unavailable requirement"]);
const closed = {
  ...hold,
  data: {
    ...hold.data,
    status: "completed",
    postBind: { ...hold.data.postBind, closure: { outcome: "waived" } },
  },
} as Work;
assert.deepEqual(deliveryHolds(delivery, [closed]), []);
const review = {
  id: "bundle",
  data: AmsRenewalSchema.parse({
    accountId: primary.id,
    policyIds: [policy.id, "second"],
    title: "Combined renewal",
    expirationDate: policy.data.expirationDate,
    followUpDate: "2027-01-25",
  }),
} as AmsRecord<"renewals">;
function claim(
  id: string,
  policyId: string,
  status: "open" | "closed",
): AmsRecord<"claims"> {
  const stamp = "2027-01-04T13:30:00.000Z";
  return {
    id,
    kind: "claims",
    archivedAt: null,
    revision: 1,
    version,
    createdBy: "csr",
    updatedBy: "csr",
    createdAt: stamp,
    updatedAt: stamp,
    data: AmsClaimSchema.parse({
      accountId: "former",
      policyId,
      status,
      dateOfLoss: "2026-12-20",
      reportedDate: "2027-01-04",
      description: "Private details",
    }),
  };
}
const book: Book = {
  ...base,
  policies: [policy, { ...policy, id: "second" }],
  services: [delivery, closed],
  renewals: [review],
  claims: [
    claim("one", policy.id, "closed"),
    claim("two", policy.id, "open"),
    claim("three", "second", "open"),
    { ...claim("four", policy.id, "open"), archivedAt: day },
  ],
  policychanges: [
    { data: { policyId: policy.id, status: "scheduled" } },
    { data: { policyId: policy.id, status: "applied" } },
  ] as AmsRecord<"policychanges">[],
};
const current = serviceBook(book, members, day);
assert.deepEqual(
  current.rows.map((r) => r.title),
  ["Policy delivery", "Combined renewal"],
);
const brief = renewalBrief(book, term);
assert.match(brief, /Premium \$1,205\.00 · 1 vehicles, people or property/);
assert.match(
  brief,
  /Claims on file 2 \(1 not closed\) · Open service items 1 · Scheduled changes 1/,
);
assert.match(brief, /Tools · Limit \$25,000 · Deductible \$500/);
assert.doesNotMatch(brief, /Private/);
const more = {
  ...delivery,
  id: "another",
  data: {
    ...delivery.data,
    postBind: { ...delivery.data.postBind, previousId: "delivery" },
  },
};
const delivered = {
  ...delivery,
  data: {
    ...delivery.data,
    status: "completed",
    postBind: { ...delivery.data.postBind, closure: { outcome: "delivered" } },
  },
} as Work;
const next = serviceBook(
  { ...book, services: [more, delivered] },
  members,
  day,
);
assert.equal(next.terms.get(policy.id)?.latestDelivery?.id, "another");
assert.equal(next.rows.filter((r) => r.kind === "request").length, 1);

const unassigned = {
  ...hold,
  data: {
    ...hold.data,
    postBind: { ...hold.data.postBind, blocksId: undefined },
  },
};
const form = new FormData();
form.set("ownerId", "csr");
form.set("dueDate", day);
form.set("prerequisites", unassigned.id);
const plan = AmsPolicyServiceSchema.parse(
  servicingData(
    "delivery",
    form,
    { ...term, latestDelivery: delivered, requests: [unassigned] },
    [],
  ),
);
assert.deepEqual(plan, {
  type: "delivery",
  ownerId: "csr",
  dueDate: day,
  previous: { id: "delivery", version },
  prerequisites: [{ id: "hold", version }],
});
// A renewal started early covers the client's other policies expiring that day, unless taken off.
const pair = (id: string, extra = {}, archivedAt: string | null = null) =>
  ({ ...policy, id, archivedAt, data: { ...policy.data, number: id, status: "active", ...extra } }) as typeof policy;
const same = [
  pair("same-day"),
  pair("other-day", { expirationDate: "2099-01-01" }),
  pair("draft", { status: "draft" }),
  pair("elsewhere", { accountId: "someone" }),
  pair("planned"),
  pair("void", {}, "2026-01-01T00:00:00.000Z"),
];
const early = { ...term, renewals: [] };
const planned = { ...review, data: { ...review.data, policyIds: ["planned"] } } as AmsRecord<"renewals">;
const sameDay = { policies: [policy, ...same], renewals: [planned] } as unknown as Book;
assert.deepEqual(expiringTogether(sameDay, early, day).map((p) => p.id), ["same-day"]);
// A renewal that was closed for a wrong end date is not one of the policy with the right date.
const [before, then, since] = ["2027-01-05", "2027-01-06", "2027-01-07"].map((on) => `${on}T12:00:00.000Z`);
const lost = { stage: "lost", closedAt: then };
for (const [updatedAt, change, counts] of [
  [since, { expirationDate: "2026-03-01" }, true],
  [since, { expirationDate: "2026-03-01", ...lost }, false],
  [before, { expirationDate: "2026-03-01", ...lost }, false],
  [since, { expirationDate: policy.data.expirationDate, ...lost }, true],
  // A few weeks off, it is still the same one, unless the policy was corrected afterwards.
  [before, { expirationDate: "2027-01-29", ...lost }, true],
  [since, { expirationDate: "2027-01-29", ...lost }, false],
  [before, { expirationDate: "2027-01-28", ...lost }, false],
] as const) {
  const about = { ...planned, data: { ...planned.data, ...change } };
  const file = { ...base, policies: [policy, { ...pair("planned"), updatedAt }], renewals: [about] } as unknown as Book;
  assert.deepEqual(
    [serviceBook(file, members, day).terms.get("planned")!.renewals.length, expiringTogether(file, early, day).length],
    counts ? [1, 0] : [0, 1],
    JSON.stringify([updatedAt, change]),
  );
}
const both = ["lost", "review"].map((stage) => ({ ...planned, id: stage, data: { ...planned.data, stage } }));
assert.deepEqual(
  serviceBook({ ...base, policies: [pair("planned")], renewals: both } as unknown as Book, members, day).terms.get("planned")!.renewals.map((r) => r.id),
  ["review", "lost"],
  "the open one comes first",
);
const together = new FormData();
for (const [key, value] of Object.entries({ ownerId: "csr", dueDate: day, nextAction: "Review", notes: "", alsoPolicyIds: "same-day" })) together.append(key, value);
assert.deepEqual(
  (AmsPolicyServiceSchema.parse(servicingData("renewal", together, early, [])) as { alsoPolicyIds: string[] }).alsoPolicyIds,
  ["same-day"],
);
// Closing starts from the next terms on file.
const shared = { ...review, data: { ...review.data, policyIds: [policy.id, "same-day"] } } as AmsRecord<"renewals">;
const nextYear = { effectiveDate: policy.data.expirationDate, expirationDate: "2099-01-01" };
const nextOf = (id: string, extra = {}) => pair(`next-${id}`, { previousPolicyId: id, ...nextYear, ...extra });
const after = (...later: (typeof policy)[]) =>
  ({ policies: [policy, pair("same-day"), ...later] }) as unknown as Book;
assert.deepEqual(renewalResult(after(), shared), { stage: "", replacementPolicyIds: [] }, "nothing is suggested");
assert.deepEqual(renewalResult(after(nextOf(policy.id)), shared), { stage: "partial", replacementPolicyIds: [`next-${policy.id}`] });
assert.equal(renewalResult(after(nextOf(policy.id), nextOf("same-day"), nextOf("unrelated")), shared).stage, "renewed");
assert.deepEqual(renewalResult(after(nextOf(policy.id, { status: "draft" })), shared), { stage: "", replacementPolicyIds: [] });
// So does one that continues the number without a link, unless it could be another policy's.
const moved = nextOf("same-day", { previousPolicyId: null, number: "SAME DAY" });
assert.deepEqual(renewalResult(after(moved), shared), { stage: "partial", replacementPolicyIds: ["next-same-day"] });
const twice = pair("copy", { number: "same-day" });
assert.deepEqual(renewalResult(after(moved, twice), shared), { stage: "", replacementPolicyIds: [] });
assert.deepEqual(renewalResult(after(nextOf(policy.id), moved, twice), shared), { stage: "", replacementPolicyIds: [`next-${policy.id}`] });
assert.deepEqual(closingNotes(after(moved, twice), shared), [
  "The next term of same-day could follow more than one policy. Check whether one was entered twice before you close this as renewed.",
]);
// One that was not in force the day the policy ended is never chosen for a person, who is told why.
assert.deepEqual(closingNotes(after(nextOf(policy.id), moved), shared), []);
for (const gap of [
  { effectiveDate: "2098-12-01" },
  { reinstatements: [{ cancellationDate: nextYear.effectiveDate, effectiveDate: "2098-12-01" }] },
]) {
  const late = after(nextOf(policy.id), nextOf("same-day", gap));
  assert.deepEqual(renewalResult(late, shared), { stage: "", replacementPolicyIds: [`next-${policy.id}`] }, "a person chooses the outcome");
  assert.deepEqual(closingNotes(late, shared), [
    `The next term of same-day was not in force on ${dateLabel(nextYear.effectiveDate)}, the day the policy ended. Choose it only if you count the policy as renewed.`,
  ]);
}
// Nor is one of several, or the one that follows a policy which ended early. Cancelled on its last day, it did not.
const again = pair("again", { previousPolicyId: "same-day", ...nextYear });
const cancelled = (cancellationDate: string, ...later: (typeof policy)[]) =>
  ({ policies: [policy, pair("same-day", { status: "cancelled", cancellationDate }), nextOf(policy.id), ...later] }) as unknown as Book;
for (const [book, note] of [
  [after(nextOf(policy.id), nextOf("same-day"), again), "same-day has 2 next terms on file. Choose what renewed it, and void a term that was entered by mistake."],
  [after(nextOf(policy.id), nextOf("same-day"), { ...again, data: { ...again.data, status: "cancelled", cancellationDate: "2098-12-01" } } as typeof policy), "same-day has 2 next terms on file. Choose what renewed it, and void a term that was entered by mistake."],
  [cancelled("2027-02-20", nextOf("same-day")), `same-day was cancelled on ${dateLabel("2027-02-20")}, before its next term began. Choose it only if you count the policy as renewed.`],
] as const) {
  assert.deepEqual(renewalResult(book, shared), { stage: "", replacementPolicyIds: [`next-${policy.id}`] }, note);
  assert.deepEqual(closingNotes(book, shared), [note]);
}
assert.deepEqual([renewalResult(cancelled(nextYear.effectiveDate, nextOf("same-day")), shared).stage, closingNotes(cancelled(nextYear.effectiveDate, nextOf("same-day")), shared)], ["renewed", []]);
// Without a next term, a cancelled policy is one that was not renewed.
assert.deepEqual([renewalResult(cancelled("2027-02-20"), shared), closingNotes(cancelled("2027-02-20"), shared)], [{ stage: "partial", replacementPolicyIds: [`next-${policy.id}`] }, []]);
// How many were kept is counted in policies. One with two next terms was kept once.
const three = [policy, pair("same-day"), pair("third")];
for (const [stage, replacementPolicyIds, count] of [
  ["renewed", [`next-${policy.id}`, "next-same-day", "again", "next-third"], 3],
  ["partial", ["next-same-day", "again"], 1],
  ["partial", [`next-${policy.id}`, "next-same-day", "again"], 2],
  // One that was voided since is no longer on file.
  ["partial", ["voided"], 1],
  ["partial", ["next-same-day", "voided"], 1],
  ["lost", [], 0],
] as const) {
  const ended = { ...shared, data: { ...shared.data, policyIds: three.map((p) => p.id), stage, replacementPolicyIds } };
  const file = { ...base, policies: [...three, ...three.map((p) => nextOf(p.id)), again], renewals: [ended] };
  assert.equal(renewalCases(file as unknown as Book)[0].retained, count, JSON.stringify([stage, replacementPolicyIds]));
}
// So it is when two of them share a number and one was cancelled, in either order.
const twins = [
  pair("twin-1", { number: "TWIN", status: "cancelled", cancellationDate: "2027-02-20" }),
  pair("twin-2", { number: "TWIN" }),
];
const theirs = [nextOf("twin-1", { number: "TWIN-B" }), pair("next-twin-2", { number: "TWIN", ...nextYear })];
for (const ids of [["twin-1", "twin-2", policy.id], ["twin-2", "twin-1", policy.id]]) {
  const ended = { ...shared, data: { ...shared.data, policyIds: ids, stage: "partial", replacementPolicyIds: theirs.map((p) => p.id) } };
  const file = { ...base, policies: [policy, ...twins, ...theirs], renewals: [ended] };
  assert.equal(renewalCases(file as unknown as Book)[0].retained, 2, ids.join());
}
// The server learns which policies a person went by, as they had them on screen.
const onScreen = after({ ...nextOf(policy.id), version: "c".repeat(64) }, nextOf("same-day"));
assert.deepEqual(policiesSeen(onScreen, [policy.id, "elsewhere", `next-${policy.id}`]), [
  { id: policy.id, version },
  { id: `next-${policy.id}`, version: "c".repeat(64) },
]);
// An expiring policy is never offered as its own replacement.
assert.deepEqual(
  withoutExpiring(after(nextOf(policy.id)), shared).policies?.filter((p) => shared.data.policyIds.includes(p.id)),
  [],
);
assert.ok(withoutExpiring(after(nextOf(policy.id)), shared).policies?.some((p) => p.id === `next-${policy.id}`));

const file = {
  id: "policyCopy",
  data: {
    accountId: primary.id,
    category: "policy",
    policyId: policy.id,
    sha256: version,
  },
} as AmsRecord<"documents">;
const copies = eligibleCopies(
  {
    documents: [
      file,
      { ...file, id: "other", data: { ...file.data, accountId: "other" } },
      { ...file, id: "earlier", data: { ...file.data, policyId: "second" } },
      { ...file, id: "wrong", data: { ...file.data, category: "billing" } },
      { ...file, id: "gone", archivedAt: day },
    ],
  },
  term,
  delivery,
);
assert.deepEqual(copies, [file]);
assert.match(serviceDraft(term, delivery), /Fixture Workshop/);
assert.doesNotMatch(
  serviceDraft(term, delivery),
  /Private|Signed schedule|1,205/,
);
const endorsement = {
  ...hold,
  data: {
    ...hold.data,
    description: "Add tools",
    postBind: {
      kind: "endorsement",
      request: {
        requestedBy: "Private signer",
        reference: "Private file",
        effectiveDate: day,
      },
    },
  },
} as Work;
assert.match(serviceDraft(term, endorsement), /Add tools/);
assert.doesNotMatch(serviceDraft(term, endorsement), /Private/);
const proof = new FormData();
for (const [k, v] of Object.entries({
  occurredOn: day,
  method: "portal",
  recipient: "Example signer",
  reference: "Receipt",
  copy: file.id,
}))
  proof.set(k, v);
const validate = () =>
  AmsServiceProgressSchema.safeParse(
    servicingData("deliver", proof, term, copies),
  );
assert.equal(validate().success, false);
proof.set("confirmed", "on");
proof.set("sha256", "a".repeat(64));
const saved = validate().data;
assert.ok(
  saved?.type === "deliver" &&
    saved.copy.source === "document" &&
    saved.copy.sha256 === version,
);
proof.set("copy", "other");
assert.equal(validate().success, false);
console.log(
  "Post-bind handoffs, ownership, holds, renewal notes, copy evidence and draft privacy passed.",
);
