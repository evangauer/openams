import {
  Al3Error,
  createAl3Comparison,
  readTransactions,
  type Al3Check,
} from "@openams/contracts/al3-preview";
import { AmsError, type AmsRepository } from "./repository.js";

export { previewInput, readTransactions } from "@openams/contracts/al3-preview";

export async function previewAl3(
  bytes: Buffer,
  repo: AmsRepository,
  tenant: string,
  checks: Al3Check[] = [],
) {
  try {
    const comparison = createAl3Comparison(readTransactions(bytes), checks);
    let cursor: string | undefined;
    if (comparison.needsTerms) {
      for (let page = 0; page < 10; page++) {
        const result = await repo.list(tenant, "policies", {
          limit: 100,
          includeArchived: "false",
          cursor,
        });
        comparison.addTerms(result.items);
        cursor = result.nextCursor ?? undefined;
        if (!cursor) break;
      }
    }
    return comparison.preview(undefined, Boolean(cursor));
  } catch (error) {
    if (error instanceof Al3Error)
      throw new AmsError(error.status, error.code, error.message);
    throw error;
  }
}
