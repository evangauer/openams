// Which policy a next term belongs to, for every combination of a few records on file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AmsPolicySchema, isContested, isRenewed, nextTerms } from "@openams/contracts";

const day = "2027-07-01";
const record = (id, data, archivedAt = null) => ({
  id,
  archivedAt,
  data: AmsPolicySchema.parse({
    accountId: "client", number: "NT-1", line: "Homeowners", carrier: "Evergreen Fixture",
    effectiveDate: "2026-07-01", expirationDate: day, premiumCents: 180_000, ...data,
  }),
});
const states = {
  active: {}, cancelled: { status: "cancelled", cancellationDate: "2027-06-15" }, draft: { status: "draft" }, voided: {},
};
const combinations = (n, choices) => (n ? combinations(n - 1, choices).flatMap((rest) => choices.map((one) => [...rest, one])) : [[]]);
/** Written from the side of the next term: the one policy it belongs to, if any. */
const ownerOf = (next, policies) => {
  if (next.data.previousPolicyId) return next.data.previousPolicyId;
  const all = policies.filter((p) => !p.archivedAt && p.data.status !== "draft");
  const kept = all.filter((p) => p.data.status !== "cancelled");
  const [only, ...more] = kept.length ? kept : all;
  return more.length ? undefined : only?.id;
};

test("a next term belongs to one policy at most, whatever is on file and in any order", () => {
  const files = combinations(3, Object.keys(states)).map((chosen) =>
    chosen.map((state, at) => record(`policy-${at}`, { status: "active", ...states[state] }, state === "voided" ? day : null)));
  const nexts = combinations(2, [null, 0, 1].flatMap((link) =>
    [{}, { cancellationDate: "2027-09-01" }, { cancellationDate: day }, "draft", "voided"].map((state) => [link, state])));
  let shared = 0;
  for (const policies of files)
    for (const chosen of nexts) {
      const terms = chosen.map(([link, state], at) =>
        record(`next-${at}`, {
          status: "active", effectiveDate: day, expirationDate: "2028-07-01",
          previousPolicyId: link === null ? null : `policy-${link}`,
          ...(state === "draft" ? { status: "draft" } : state !== "voided" && state.cancellationDate && { status: "cancelled", ...state }),
        }, state === "voided" ? day : null));
      // Voided, a draft or cancelled from its first day, it follows nothing.
      const counted = terms.filter(({ archivedAt, data }) => !archivedAt && data.status !== "draft" && data.cancellationDate !== day);
      const onFile = [...policies, ...terms];
      const found = policies.map((policy) => nextTerms(policy, onFile).map(({ id }) => id));
      const what = () => JSON.stringify(onFile.map(({ id, archivedAt, data }) => [id, archivedAt ? "voided" : data.status, data.cancellationDate, data.previousPolicyId]));
      assert.equal(new Set(found.flat()).size, found.flat().length, what());
      for (const [at, policy] of policies.entries()) {
        const own = counted.filter((next) => ownerOf(next, policies) === policy.id);
        const linked = own.filter((next) => next.data.previousPolicyId);
        const expected = linked.length ? linked : own;
        assert.deepEqual(found[at], expected.map(({ id }) => id), what());
        assert.deepEqual(nextTerms(policy, onFile.toReversed()).map(({ id }) => id).sort(), found[at], what());
        assert.equal(isRenewed(policy, onFile), expected.length === 1, what());
        // Without one of its own, it says so when another policy could have it as well.
        const contested = !expected.length && counted.some((next) => !next.data.previousPolicyId);
        assert.equal(isContested(policy, onFile), contested, what());
        if (contested) shared += 1;
      }
    }
  assert.ok(shared > 1000);
});
