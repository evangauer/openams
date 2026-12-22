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
import type { Book } from "../src/features/agency/model";
import {
  deliveryHolds,
  eligibleCopies,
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
