import {
  AMS_INTEREST_TYPES,
  contentsProblem,
  itemFact,
  itemLine,
  itemName,
  usualContents,
  withoutItems,
  type AmsCoverage,
  type AmsData,
  type AmsInterestType,
  type AmsItem,
  type AmsItemKind,
  type AmsPolicyForm,
  type AmsPolicyInterest,
  type AmsPolicyItem,
} from "@openams/contracts";
import { sameAccount } from "./account-identity-model";
import { money, type AmsRecord, type Book } from "./model";

export type Exposure = AmsRecord<"exposures">;
type Policy = AmsData<"policies">;
export type Contents = Pick<Policy, "coverages" | "exposureIds"> & {
  interests: AmsPolicyInterest[];
  forms: AmsPolicyForm[];
};
/** The same as a record has it: a list nobody filled in may be missing. */
export type SavedContents = { [key in keyof Contents]?: Contents[key] };
export const CONTENT_FIELDS = [
  "coverages",
  "exposureIds",
  "interests",
  "forms",
] as const satisfies readonly (keyof Contents)[];

/** What a policy covers while it is being typed. */
export interface ContentsDraft extends Contents {
  /** Vehicles, people and property typed or changed here, saved with the policy. */
  items: Record<string, AmsPolicyItem>;
  /** Coverage names offered for the line. Those left empty are not saved. */
  offered: string[];
}
export const startContents = (from: SavedContents = {}): ContentsDraft => ({
  coverages: from.coverages ?? [],
  exposureIds: from.exposureIds ?? [],
  interests: from.interests ?? [],
  forms: from.forms ?? [],
  items: {},
  offered: [],
});

export const ITEM_WORDS: Record<AmsItemKind, { one: string; many: string }> = {
  vehicle: { one: "vehicle", many: "Vehicles" },
  driver: { one: "driver", many: "Drivers" },
  building: { one: "property", many: "Property" },
  location: { one: "location", many: "Locations" },
  equipment: { one: "equipment", many: "Equipment" },
  payroll: { one: "payroll class", many: "Payroll" },
  operations: { one: "operation", many: "Operations" },
};
/** Who drives and what is paid can't be financed or insured by themselves. */
const COVERABLE: readonly AmsItemKind[] = [
  "vehicle",
  "building",
  "location",
  "equipment",
];
/** An item's name, or what it will be until it has one. */
export const itemLabel = (item: AmsItem) =>
  itemName(item) || `New ${ITEM_WORDS[item.data.kind].one}`;
export const coverable = (items: AmsItem[]) =>
  items.filter((item) => COVERABLE.includes(item.data.kind));

/** The account's own vehicles, people and property. */
export const accountItems = (
  book: Book,
  accountId: string | null | undefined,
) =>
  accountId
    ? ((book.exposures || []) as Exposure[]).filter(
        (item) =>
          !item.archivedAt && sameAccount(book, item.data.accountId, accountId),
      )
    : [];
const NO_ADDRESS: AmsPolicyItem["address"] = {
  line1: "",
  line2: "",
  city: "",
  state: "",
  postalCode: "",
  country: "US",
};
const asItem = ({ expectedVersion: _version, id, ...data }: AmsPolicyItem) =>
  ({ id, data: { ...data, accountId: "", importOrigin: null } }) as AmsItem;
/** The listed items as they read now, with what was typed here. */
export const draftItems = (
  draft: ContentsDraft,
  saved: Exposure[],
): AmsItem[] =>
  draft.exposureIds.flatMap((id) => {
    const typed = draft.items[id];
    if (typed) return [asItem(typed)];
    const item = saved.find((record) => record.id === id);
    return item ? [item] : [];
  });

export function addItem(
  draft: ContentsDraft,
  kind: AmsItemKind,
  id: string,
): ContentsDraft {
  return {
    ...draft,
    exposureIds: [...draft.exposureIds, id],
    items: {
      ...draft.items,
      [id]: {
        id,
        kind,
        name: "",
        address: NO_ADDRESS,
        description: "",
        values: {},
      },
    },
  };
}
export const listItem = (draft: ContentsDraft, id: string): ContentsDraft => ({
  ...draft,
  exposureIds: [...draft.exposureIds, id],
});
export function changeItem(
  draft: ContentsDraft,
  saved: Exposure[],
  id: string,
  patch: Partial<
    Pick<AmsPolicyItem, "name" | "address" | "description" | "values">
  >,
): ContentsDraft {
  const record = saved.find((item) => item.id === id);
  const current: AmsPolicyItem | undefined =
    draft.items[id] ??
    (record && {
      id,
      expectedVersion: record.version,
      kind: record.data.kind,
      name: record.data.name,
      address: record.data.address,
      description: record.data.description,
      values: record.data.values,
    });
  if (!current) return draft;
  const next = { ...current, ...patch };
  // A name taken from the details follows them until someone types another.
  if (patch.name === undefined && current.name === derivedName(current))
    next.name = derivedName(next);
  return { ...draft, items: { ...draft.items, [id]: next } };
}
/** Takes an item off, with the coverages and interests that were only for it. */
export function dropItem(draft: ContentsDraft, id: string): ContentsDraft {
  const { [id]: _gone, ...items } = draft.items;
  return { ...withoutItems(draft, new Set([id])), items };
}
/** Keeps what was typed when the policy turns out to be another account's. */
export function forAccount(draft: ContentsDraft, saved: Exposure[]) {
  const here = new Set(saved.map((item) => item.id));
  const gone = draft.exposureIds.filter(
    (id) =>
      !here.has(id) && (!draft.items[id] || draft.items[id].expectedVersion),
  );
  return gone.reduce(dropItem, draft);
}

const applied = <R extends { exposureIds?: string[] }>(
  row: R,
  exposureIds?: string[],
): R => {
  const { exposureIds: _before, ...rest } = row;
  return (exposureIds?.length ? { ...rest, exposureIds } : rest) as R;
};
/** Turns one item on or off for a coverage or interest. Without any it is the whole policy's. */
export const toggleApplies = <R extends { exposureIds?: string[] }>(
  row: R,
  id: string | null,
) =>
  id === null
    ? applied(row)
    : applied(
        row,
        row.exposureIds?.includes(id)
          ? row.exposureIds.filter((other) => other !== id)
          : [...(row.exposureIds ?? []), id],
      );
export const appliesText = (
  row: { exposureIds?: string[] },
  items: AmsItem[],
) =>
  row.exposureIds
    ? items
        .filter((item) => row.exposureIds!.includes(item.id))
        .map(itemLabel)
        .join(", ")
    : "Whole policy";

/** A policy's coverage in one line, with the vehicle or property it is for. */
export const coverageText = (row: AmsCoverage, book: Book) =>
  [
    row.name,
    row.limit && `Limit ${row.limit}`,
    row.deductible && `Deductible ${row.deductible}`,
    row.exposureIds &&
      `For ${appliesText(row, (book.exposures || []) as Exposure[])}`,
    row.notes,
  ]
    .filter(Boolean)
    .join(" · ");

const nameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** Entered on each vehicle, the way declarations list them. */
export const VEHICLE_COVERAGES = ["Comprehensive", "Collision"] as const;
const vehicleCoverages = (line: string) =>
  VEHICLE_COVERAGES.filter((name) =>
    usualContents(line).coverages.includes(name),
  );
/** The coverages an item's own details ask about. */
export const itemCoverages = (line: string, kind: AmsItemKind) =>
  kind === "vehicle" ? vehicleCoverages(line) : [];
/** Whether a coverage says no more than its vehicle's details already show. */
export const shownOnItem = (row: AmsCoverage, items: AmsItem[], line: string) =>
  !row.limit &&
  !row.notes &&
  row.premiumCents === undefined &&
  items.some(({ id, data }) =>
    itemCoverages(line, data.kind).some((name) => onlyFor(row, id, name)),
  );
const onlyFor = (row: AmsCoverage, id: string, name: string) =>
  row.exposureIds?.length === 1 &&
  row.exposureIds[0] === id &&
  nameKey(row.name) === nameKey(name);
export const itemDeductible = (
  draft: ContentsDraft,
  id: string,
  name: string,
) => draft.coverages.find((row) => onlyFor(row, id, name))?.deductible ?? "";
export function setItemDeductible(
  draft: ContentsDraft,
  id: string,
  name: string,
  deductible: string,
): ContentsDraft {
  const at = draft.coverages.findIndex((row) => onlyFor(row, id, name));
  if (at < 0)
    return deductible
      ? {
          ...draft,
          coverages: [
            ...draft.coverages,
            { name, limit: "", deductible, notes: "", exposureIds: [id] },
          ],
        }
      : draft;
  const row = { ...draft.coverages[at], deductible };
  const empty =
    !deductible && !row.limit && !row.notes && row.premiumCents === undefined;
  return {
    ...draft,
    coverages: empty
      ? draft.coverages.filter((_, index) => index !== at)
      : draft.coverages.with(at, row),
  };
}
/** A plain number typed as a limit or deductible, written as the amount it is. */
export const amountText = (text: string) =>
  /^(\d{3,12}|\d{1,3}(,\d{3})+)$/.test(text.trim())
    ? `$${Number(text.replaceAll(",", "")).toLocaleString("en-US")}`
    : text;
/** The line's usual coverages that aren't listed yet. */
export function usualCoverages(line: string, draft: ContentsDraft) {
  const listed = new Set(draft.coverages.map((row) => nameKey(row.name)));
  const each: readonly string[] = vehicleCoverages(line);
  return usualContents(line).coverages.filter(
    (name) => !each.includes(name) && !listed.has(nameKey(name)),
  );
}
export const addUsual = (line: string, draft: ContentsDraft): ContentsDraft => {
  const names = usualCoverages(line, draft);
  return {
    ...draft,
    offered: [...draft.offered, ...names],
    coverages: [
      ...draft.coverages,
      ...names.map((name) => ({ name, limit: "", deductible: "", notes: "" })),
    ],
  };
};
export const newInterest = (
  type: AmsInterestType,
  id: string,
  itemId?: string,
): AmsPolicyInterest => ({
  id,
  type,
  name: "",
  address: NO_ADDRESS,
  email: "",
  reference: "",
  ...(itemId && { exposureIds: [itemId] }),
});

/** What the itemized premiums come to, when they don't match the term's. */
export function premiumNote(
  coverages: AmsCoverage[],
  premiumCents: number | null | undefined,
) {
  const priced = coverages.filter((row) => row.premiumCents !== undefined);
  if (!priced.length) return "";
  const total = priced.reduce((sum, row) => sum + row.premiumCents!, 0);
  if (total === premiumCents)
    return "Coverage premiums add up to the term premium.";
  return premiumCents
    ? `Coverage premiums add up to ${money(total)}. The term premium is ${money(premiumCents)}.`
    : `Coverage premiums add up to ${money(total)}.`;
}

/**
 * Forms from a pasted list, one a line: a number, its edition and what follows. A line
 * without a clear edition keeps the number and leaves the rest as the title.
 */
export function parseForms(text: string): AmsPolicyForm[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 200)
    .map((line) => {
      const found =
        /^([A-Z]{2,4} \d{2} \d{2}) \(?(\d{2}[ /-]\d{2,4})\)?[ :,-]*(.*)$/i.exec(
          line,
        ) ??
        /^(.*?\d.*?) \(?(\d{1,2}[/-]\d{2,4})\)?[ :,-]*(.*)$/.exec(line) ??
        /^([A-Z]{2,4} \d{2} \d{2})()[ :,-]*(.*)$/i.exec(line) ??
        /^(\S*\d\S*)()[ :,-]*(.*)$/.exec(line);
      const [, number, edition, title] = found ?? ["", line, "", ""];
      return {
        number: number.slice(0, 500),
        edition: edition.slice(0, 40),
        title: title.slice(0, 500),
      };
    });
}

const blank = (address: AmsPolicyItem["address"]) =>
  !address.line1 && !address.line2 && !address.city && !address.postalCode;
/** The name an item's details give it. */
function derivedName(item: AmsPolicyItem) {
  const read = asItem(item);
  const fact = (key: string) => itemFact(read, key);
  switch (item.kind) {
    case "vehicle":
    case "equipment":
      return (
        [fact("year"), fact("make"), fact("model")].filter(Boolean).join(" ") ||
        fact("vin") ||
        fact("serialNumber")
      );
    case "building":
    case "location":
      return item.address.line1.trim();
    case "payroll":
      return (
        fact("classification") ||
        (fact("classCode") && `Class ${fact("classCode")}`)
      );
    case "operations":
      return fact("operations").slice(0, 500);
    case "driver":
      return "";
  }
}
const missingName: Record<AmsItemKind, string> = {
  vehicle: "Enter each vehicle’s VIN, or its year, make and model.",
  driver: "Enter each driver’s name.",
  building: "Enter each property’s street address or a name for it.",
  location: "Enter each location’s street address or a name for it.",
  equipment: "Describe each piece of equipment.",
  payroll: "Enter each payroll class’s code or description.",
  operations: "Describe the operations.",
};
const untouched = (item: AmsPolicyItem) =>
  !item.expectedVersion &&
  !item.name.trim() &&
  !item.description.trim() &&
  !Object.keys(item.values).length;

/** Without blank rows and the usual coverages nobody filled in. */
function typedCoverages({
  coverages = [],
  offered = [],
}: Partial<ContentsDraft>) {
  const suggested = new Set(offered.map(nameKey));
  return coverages.filter(
    (row) =>
      row.limit.trim() ||
      row.deductible.trim() ||
      row.notes.trim() ||
      row.premiumCents !== undefined ||
      (row.name.trim() && !suggested.has(nameKey(row.name))),
  );
}

/** What to save, or the first thing to fix. */
export function finishContents(
  draft: ContentsDraft,
  saved: Exposure[],
): { contents: Contents; items: AmsPolicyItem[] } | { problem: string } {
  // A vehicle nobody described was only a click on "Add vehicle".
  const empty = draft.exposureIds.filter(
    (id) =>
      draft.items[id] &&
      untouched(draft.items[id]) &&
      blank(draft.items[id].address),
  );
  const kept = empty.reduce(dropItem, draft);
  const coverages = typedCoverages(kept);
  if (coverages.some((row) => !row.name.trim()))
    return { problem: "Name each coverage." };
  const interests = kept.interests.filter(
    (row) =>
      row.name.trim() ||
      row.reference.trim() ||
      row.email.trim() ||
      !blank(row.address),
  );
  const nameless = interests.find((row) => !row.name.trim());
  if (nameless)
    return {
      problem: `Enter the ${AMS_INTEREST_TYPES[nameless.type].toLowerCase()}’s name.`,
    };
  const forms = kept.forms.filter(
    (row) => row.number.trim() || row.title.trim(),
  );
  if (forms.some((row) => !row.number.trim()))
    return { problem: "Enter each form’s number." };
  const items: AmsPolicyItem[] = [];
  for (const id of kept.exposureIds) {
    const typed = kept.items[id];
    if (!typed) continue;
    const item = { ...typed, name: typed.name.trim() || derivedName(typed) };
    if (!item.name) return { problem: missingName[item.kind] };
    const record = saved.find((other) => other.id === id);
    const same =
      record &&
      (["name", "address", "description", "values"] as const).every(
        (key) => JSON.stringify(record.data[key]) === JSON.stringify(item[key]),
      );
    if (!same) items.push(item);
  }
  const contents = {
    coverages,
    exposureIds: kept.exposureIds,
    interests,
    forms,
  };
  const problem = contentsProblem(contents);
  return problem ? { problem } : { contents, items };
}
/** The lists that differ from the policy's own. */
export const changedContents = (
  contents: Contents,
  before: SavedContents,
): Partial<Contents> =>
  Object.fromEntries(
    CONTENT_FIELDS.filter(
      (key) =>
        JSON.stringify(contents[key]) !== JSON.stringify(before[key] ?? []),
    ).map((key) => [key, contents[key]]),
  );

const count = (total: number, one: string) =>
  total && `${total} ${one}${total === 1 ? "" : "s"}`;
/** "7 coverages, 2 vehicles, 1 interest": what is on a policy, in a line. */
export const contentsSummary = (
  contents: Partial<ContentsDraft>,
  items: AmsItem[],
) =>
  [
    count(typedCoverages(contents).length, "coverage"),
    ...Object.entries(ITEM_WORDS).map(([kind, words]) => {
      const total = items.filter((item) => item.data.kind === kind).length;
      return total > 1
        ? `${total} ${words.many.toLowerCase()}`
        : total && `1 ${words.one}`;
    }),
    count(contents.interests?.length ?? 0, "interest"),
    count(contents.forms?.length ?? 0, "form"),
  ]
    .filter(Boolean)
    .join(", ");

/** A certificate request for someone with an interest in the policy. */
export function interestRequest(
  policy: AmsRecord<"policies">,
  interest: AmsPolicyInterest,
  items: AmsItem[],
) {
  // What someone finances or leases. An additional insured is on the whole policy.
  const about = coverable(items).filter((item) =>
    interest.exposureIds
      ? interest.exposureIds.includes(item.id)
      : interest.type !== "additional_insured" && interest.type !== "other",
  );
  return {
    policyIds: [policy.id],
    holderName: interest.name,
    holderAddress: interest.address,
    holderEmail: interest.email,
    description: [
      ...about.map(itemLine),
      `${AMS_INTEREST_TYPES[interest.type]}: ${interest.name}${interest.reference ? `, loan or contract ${interest.reference}` : ""}`,
    ].join("\n"),
  };
}
