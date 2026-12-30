import {
  matchDocument,
  policyNumberKey,
  type DocumentFacts,
  type DocumentMatch,
  type FiledCategory,
} from "@openams/contracts";
import type { AmsRecord, Book } from "./model";
import { searched, searchFields } from "./search-text";

export type Policy = AmsRecord<"policies">;
export type Document = {
  sha256: string;
  name: string;
  receivedAt: string;
  /** What the document says about its policy. Missing when reading it failed. */
  found?: DocumentFacts;
  filed?: { policyId: string; documentId: string; at: string; by: string }[];
};
export type Placed = {
  file: Document;
  match: DocumentMatch<Policy>;
  category: FiledCategory;
};
/** What a person decided about one document. */
export type Choice = { on?: boolean; policyId?: string; category?: FiledCategory };

/** Finds each document's policy in the open book, those that are certain first. */
export function placeDocuments(files: Document[], book: Book): Placed[] {
  if (!files.length) return [];
  const byNumber = new Map<string, Policy[]>();
  for (const policy of (book.policies ?? []) as Policy[]) {
    if (policy.archivedAt) continue;
    const key = policyNumberKey(policy.data.number);
    const terms = byNumber.get(key);
    if (terms) terms.push(policy);
    else byNumber.set(key, [policy]);
  }
  return files
    .map((file) => ({
      file,
      match: matchDocument(
        file.found ?? { numbers: [], dates: [], category: "other", read: false },
        (key) => byNumber.get(key) ?? [],
        file.receivedAt,
      ),
      category: file.found?.category ?? "other",
    }))
    .sort((a, b) => Number(b.match.sure) - Number(a.match.sure));
}
/** The document's own policy unless someone chose another. */
export const policyFor = ({ match }: Placed, choice?: Choice) =>
  choice?.policyId ?? (match.sure ? match.terms[0].id : undefined);
/** Ticked: by a person, or because the document itself says where it belongs. */
export function isChosen(placed: Placed, choice?: Choice) {
  const policyId = policyFor(placed, choice);
  if (!policyId) return false;
  const already = placed.file.filed?.some((entry) => entry.policyId === policyId);
  return choice?.on ?? (!already && (placed.match.sure || !!choice?.policyId));
}

export type PolicyIndex = {
  policy: Policy;
  client: string;
  key: string;
  fields: ReturnType<typeof searched>;
}[];
export function indexPolicies(book: Book): PolicyIndex {
  const names = new Map(
    (book.accounts ?? []).map((account) => [
      account.id,
      String((account as AmsRecord<"accounts">).data.name),
    ]),
  );
  return ((book.policies ?? []) as Policy[])
    .filter((policy) => !policy.archivedAt)
    .map((policy) => {
      const { accountId, number, line, carrier } = policy.data;
      const client = names.get(accountId) ?? "Account not found";
      const key = policyNumberKey(number);
      return { policy, client, key, fields: searched([client, number, key, line, carrier]) };
    });
}
/** The exact policy number comes first, then other matches. Newer terms lead each group. */
export function findPolicies(index: PolicyIndex, search: string, most = 8) {
  if (!search.trim()) return [];
  const key = policyNumberKey(search.trim());
  const exact = (entry: PolicyIndex[number]) => key !== "" && entry.key === key;
  const finds = searchFields(search);
  return index
    .filter((entry) => exact(entry) || finds(entry.fields))
    .sort((a, b) =>
      Number(exact(b)) - Number(exact(a)) ||
      b.policy.data.effectiveDate.localeCompare(a.policy.data.effectiveDate),
    )
    .slice(0, most);
}
