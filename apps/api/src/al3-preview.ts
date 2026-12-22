import {
  Al3Error,
  createAl3Comparison,
  readTransactions,
  type Al3Check,
} from "@openams/contracts/al3-preview";
import { AmsError, numberLink, type AmsRepository } from "./repository.js";

export { previewInput, readTransactions } from "@openams/contracts/al3-preview";

export async function previewAl3(
  bytes: Buffer,
  repo: AmsRepository,
  tenant: string,
  checks: Al3Check[] = [],
) {
  try {
    const rows = readTransactions(bytes);
    const comparison = createAl3Comparison(rows, checks);
    if (comparison.needsTerms) {
      const terms = await repo.linked(
        tenant,
        "policies",
        rows.flatMap((row) => (row.number ? [numberLink(row.number)] : [])),
      );
      comparison.addTerms(terms);
      // A renewal may carry a new number, so read the terms that follow these too.
      if (terms.length && checks.some((check) => check.kind === "renewal"))
        comparison.addTerms(
          (
            await repo.linked(
              tenant,
              "policies",
              terms.map((term) => `previous:${term.id}` as const),
            )
          ).filter((next) => !terms.some((term) => term.id === next.id)),
        );
    }
    return comparison.preview();
  } catch (error) {
    if (error instanceof Al3Error)
      throw new AmsError(error.status, error.code, error.message);
    throw error;
  }
}
