import {
  documentFacts,
  isPdf,
  type AmsActor,
  type AmsRecord,
  type DocumentFacts,
  type FiledCategory,
} from "@openams/contracts";
import { pathFor, verifiedOriginal, type DownloadDependencies } from "./carrier-files.js";
import type { CarrierFile, CarrierStore } from "./carrier-store.js";
import { readPdfText } from "./document-text.js";
import { verifiedFile } from "./files.js";
import { AmsError, repeatableId } from "./repository.js";
import type { AmsService } from "./service.js";

type Document = AmsRecord<"documents">;
export interface FilingChoice {
  sha256: string;
  policyId: string;
  category: FiledCategory;
}
export interface Filed {
  filed: { sha256: string; policyId: string; documentId: string }[];
  /** The documents on their policies. */
  records: Document[];
  failed: { sha256: string; message: string }[];
  /** Files the time ran out for. Asking again goes on with them. */
  more: string[];
}

/** Reads what a carrier's PDF says about where it belongs, once, and keeps it. */
export async function readFacts(
  store: CarrierStore,
  tenantId: string,
  file: Pick<CarrierFile, "sha256" | "name">,
  bytes: Buffer,
): Promise<DocumentFacts> {
  const text = await readPdfText(bytes, { timeoutMs: 10_000, lastTry: true });
  const found = documentFacts(file.name, text?.text ?? "");
  await store.mark(tenantId, file.sha256, { found });
  return found;
}

/**
 * Files carrier documents on the policies a person chose. Each is one ordinary document
 * on the account, kept as the original that was received. One that can't be filed never
 * holds up the others, and asking again never files a document twice.
 */
export async function fileDocuments(
  deps: DownloadDependencies,
  service: AmsService,
  actor: AmsActor,
  choices: FilingChoice[],
  deadline: number,
): Promise<Filed> {
  const result: Filed = { filed: [], records: [], failed: [], more: [] };
  for (const choice of choices) {
    const { sha256, policyId } = choice;
    if (Date.now() > deadline) {
      result.more.push(sha256);
      continue;
    }
    try {
      const document = await fileOne(deps, service, actor, choice);
      result.filed.push({ sha256, policyId, documentId: document.id });
      result.records.push(document);
    } catch (error) {
      if (!(error instanceof AmsError) || error.status >= 500) throw error;
      result.failed.push({ sha256, message: error.message });
    }
  }
  return result;
}

async function fileOne(
  deps: DownloadDependencies,
  service: AmsService,
  actor: AmsActor,
  { sha256, policyId, category }: FilingChoice,
) {
  const { tenantId } = actor;
  const store = deps.carrierFiles!.store;
  const repository = deps.repository();
  const { file, bytes } = await verifiedOriginal(deps, tenantId, sha256);
  if (!isPdf(file.name))
    throw new AmsError(422, "not_a_document", "Only a PDF can be filed to a policy.");
  const before = file.filed ?? [];
  const same = before.find((entry) => entry.policyId === policyId);
  const earlier =
    same && (await repository.get(tenantId, "documents", same.documentId));
  if (earlier) return earlier;
  const policy = await repository.get(tenantId, "policies", policyId);
  if (!policy || policy.archivedAt)
    throw new AmsError(404, "not_found", "This policy is no longer in your records.");
  const { accountId } = policy.data;
  let document: Document;
  try {
    const saved = await service.createDocument(actor, {
      // The same choice made twice, or by two people at once, is one document.
      id: repeatableId({ file: sha256, policyId }),
      action: "create",
      kind: "documents",
      reason: "",
      data: {
        accountId,
        policyId,
        ...verifiedFile(file.name, bytes),
        bytes: file.bytes,
        // The inbox keeps every original for good, so the document points to it.
        storageKey: pathFor(tenantId, sha256),
        category,
        supersedesId: null,
        description: `Received from the carrier on ${file.receivedAt.slice(0, 10)}`,
      },
    });
    document = saved.records.find((r): r is Document => r.kind === "documents")!;
  } catch (error) {
    if (!(error instanceof AmsError) || error.code !== "idempotency_conflict") throw error;
    // Someone else filed it here first, or an earlier try chose another category.
    const found = await onPolicy(deps, tenantId, accountId, policyId, sha256);
    if (!found) throw error;
    document = found;
  }
  await store.mark(tenantId, sha256, {
    pending: "done",
    // Some documents are for more than one policy.
    filed: [
      ...before,
      {
        policyId,
        documentId: document.id,
        at: new Date().toISOString(),
        by: actor.userId,
      },
    ],
  });
  await store.review(tenantId, sha256, actor.userId);
  return document;
}

async function onPolicy(
  deps: DownloadDependencies,
  tenantId: string,
  accountId: string,
  policyId: string,
  sha256: string,
) {
  let cursor: string | undefined;
  do {
    const page = await deps.repository().list(tenantId, "documents", {
      accountId,
      limit: 100,
      cursor,
      includeArchived: "false",
    });
    const found = page.items.find(
      ({ data }) => data.policyId === policyId && data.sha256 === sha256,
    );
    if (found) return found;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return null;
}
