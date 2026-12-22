import {
  amsPolicyStatusAt,
  withoutItems,
  type AmsCommand,
  type AmsData,
  type AmsKind,
  type AmsPolicyItem,
  type AmsRecord,
} from "@openams/contracts";
import {
  accountScope,
  AmsError,
  digest,
  type AmsRepository,
  type AmsTransaction,
} from "./repository.js";

type Exposure = AmsRecord<"exposures">;
/** The actions that can save vehicles, people and property along with the record. */
const SAVES_ITEMS: Partial<Record<AmsKind, readonly AmsCommand["action"][]>> = {
  policies: [
    "create",
    "update",
    "policy.add",
    "policy.correct",
    "policy.endorse",
    "policy.renew",
  ],
  opportunities: [
    "create",
    "update",
    "opportunity.sell",
    "opportunity.binding",
  ],
};
export const savesItems = ({ kind, action }: AmsCommand) =>
  SAVES_ITEMS[kind]?.includes(action) ?? false;

/** Saves what is new or changed about the items, before the record that lists them. */
export async function savePolicyItems(
  {
    tx,
    save,
    sameAccount,
  }: {
    tx: AmsTransaction;
    save: (
      kind: "exposures",
      value: unknown,
      previous?: Exposure,
      options?: { id?: string },
    ) => Promise<Exposure>;
    sameAccount: (left: string, right: string) => Promise<boolean>;
  },
  accountId: string,
  items: AmsPolicyItem[],
) {
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new AmsError(
      422,
      "duplicate_reference",
      "Send each vehicle, person or property once.",
    );
  for (const { id, expectedVersion, ...details } of items) {
    const existing = await tx.get("exposures", id);
    if (!expectedVersion) {
      if (existing)
        throw new AmsError(
          409,
          "stale_record",
          `${existing.data.name} is already saved. Refresh before changing it.`,
        );
      await save("exposures", { ...details, accountId }, undefined, { id });
      continue;
    }
    if (
      !existing ||
      existing.archivedAt ||
      !(await sameAccount(existing.data.accountId, accountId))
    )
      throw new AmsError(
        404,
        "not_found",
        "A vehicle, person or property on this list is no longer on the account.",
      );
    if (existing.version !== expectedVersion)
      throw new AmsError(
        409,
        "stale_record",
        `Someone changed ${existing.data.name}. Refresh it and review your changes before saving again.`,
      );
    const next = { ...existing.data, ...details };
    if (digest(next) !== digest(existing.data))
      await save("exposures", next, existing);
  }
}

type Changes = Partial<
  Pick<
    AmsData<"policies">,
    "coverages" | "exposureIds" | "interests" | "forms"
  >
>;
/** A policy's contents after an endorsement: each list it carries replaces the policy's. */
export function endorsedContents(change: Changes): Changes {
  const { coverages, exposureIds, interests, forms } = change;
  return {
    ...(coverages && { coverages }),
    ...(exposureIds && { exposureIds }),
    ...(interests && { interests }),
    ...(forms && { forms }),
  };
}

/** The contents without items that have since been archived. */
export async function currentContents(
  tx: AmsTransaction,
  policy: AmsData<"policies">,
) {
  const gone = new Set<string>();
  for (const id of policy.exposureIds)
    if ((await tx.get("exposures", id))?.archivedAt) gone.add(id);
  return withoutItems(policy, gone);
}

/** Policies that still count on an item: drafts, terms in force and terms to come. */
export async function policiesListing(
  repository: AmsRepository,
  tenant: string,
  itemId: string,
) {
  const item = await repository.get(tenant, "exposures", itemId);
  if (!item) return [];
  const accountIds = await accountScope(repository, tenant, item.data.accountId);
  const found: AmsRecord<"policies">[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = await repository.list(tenant, "policies", {
      accountIds,
      limit: 500,
      cursor,
      includeArchived: "false",
    });
    found.push(
      ...page.items.filter(({ data }) => data.exposureIds.includes(itemId)),
    );
    if (!page.nextCursor) return found;
    cursor = page.nextCursor;
  }
}
export function refuseListed(
  policies: AmsRecord<"policies">[],
  today: string,
) {
  const open = policies.filter(({ data }) =>
    ["draft", "active", "scheduled"].includes(amsPolicyStatusAt(data, today)),
  );
  if (open.length)
    throw new AmsError(
      409,
      "exposure_in_use",
      `It is on ${open.map(({ data }) => data.number).join(", ")}. Take it off the policy with an endorsement or a correction first.`,
    );
}
