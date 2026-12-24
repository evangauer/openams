import { randomUUID } from "node:crypto";
import {
  carrierIndex,
  findCarrier,
  recordingCommand,
  recordingPlan,
  type AmsActor,
  type AmsCommand,
  type AmsRecord,
  type ChangeResult,
} from "@openams/contracts";
import { changeReservation, changesId } from "./carrier-reconciliation.js";
import { carriersOf, matchChanges } from "./change-matching.js";
import { AmsError, repeatableId, type AmsRepository } from "./repository.js";
import type { AmsService } from "./service.js";

type Batch = AmsRecord<"carrierchanges">;
/** On its policy already, or recorded from this file to apply on its date. */
const isRecorded = (row: ChangeResult) =>
  row.status === "matched" || (!!row.recording && row.status === "scheduled");
/** Rounds in a row that may record nothing, while someone else is saving the same policies. */
const PATIENCE = 5;
/**
 * In the order they take effect, however the file lists them: an endorsement counts in the
 * premium a renewal is compared with, and can't be added once a later cancellation is on.
 */
const inOrder = (rows: ChangeResult[]) =>
  [...rows.entries()].sort(([, a], [, b]) =>
    a.fact.effectiveDate.localeCompare(b.fact.effectiveDate),
  );

export interface Recorded {
  batch: Batch;
  /** Every record saved, in its latest version. */
  records: AmsRecord[];
  recorded: number[];
  /** Chosen rows that were not recorded, and why. */
  failed: { index: number; message: string }[];
  /** Time ran out before every chosen row was tried. */
  more: boolean;
}

/**
 * Records checked changes on their policies, each with the one save a person would make
 * by hand, then checks the file again so every row shows what is now on the policy. One
 * change that can't be saved never holds up the others.
 *
 * `choose` gives the reason to record a row, or null to leave it. Safe to repeat: a
 * change that was saved before an interruption is found again, never saved twice.
 */
export async function recordChanges({
  service,
  repository,
  actor,
  sha256,
  version,
  choose,
  rule = false,
  coverageChecked = false,
  deadline = Infinity,
}: {
  service: AmsService;
  repository: AmsRepository;
  actor: AmsActor;
  sha256: string;
  /** The review the choice was made on. */
  version?: string;
  choose: (row: ChangeResult, index: number, file: string) => string | null;
  rule?: boolean;
  /** A manager confirmed the declarations for one renewal. */
  coverageChecked?: boolean;
  deadline?: number;
}): Promise<Recorded> {
  const found = await repository.get(
    actor.tenantId,
    "carrierchanges",
    changesId(sha256),
  );
  if (!found)
    throw new AmsError(404, "not_found", "Check this change file first.");
  const chosen = found.data.rows.filter((row, index) =>
    choose(row, index, found.data.name),
  );
  // The same request again, after its answer was lost, finds everything recorded.
  if (version && found.version !== version && !chosen.every(isRecorded))
    throw new AmsError(
      409,
      "stale_record",
      "This file was checked again since you reviewed it. Refresh and review the changes.",
    );
  let batch = found;
  const records = new Map<string, AmsRecord>();
  const keep = (saved: AmsRecord[]) =>
    saved.forEach((record) => records.set(`${record.kind}/${record.id}`, record));
  const recorded = new Set<number>();
  /** Already on the policy when its turn came. */
  const settled = new Set<number>();
  const failed = new Map<number, string>();
  const recheck = async () => {
    const result = await service.recheckRecorded(
      actor,
      {
        id: randomUUID(),
        kind: "carrierchanges",
        action: "carrier.reconcile",
        recordId: batch.id,
        expectedVersion: batch.version,
        data: { sha256 },
        reason: "",
      },
      { indexes: recorded, rule },
    );
    keep(result.records);
    batch = result.records.find((r): r is Batch => r.kind === "carrierchanges")!;
  };
  /** The agency's own renewal rate with a carrier, when its directory has one. */
  let directory: ReturnType<typeof carrierIndex> | undefined;
  const renewalRate = async (term: AmsRecord<"policies">) => {
    directory ??= carrierIndex(await carriersOf(repository, actor.tenantId));
    return (
      findCarrier(directory, term.data.carrier)?.data.renewalCommissionBps ?? null
    );
  };
  let more = false;
  let unsaved = false;
  let idle = 0;
  try {
    // A saved review from before file-wide checks may still be waiting for
    // the scheduler or a person. Recheck it once, before any policy write.
    if (!found.data.sourceChecked && chosen.some((row) => !isRecorded(row)))
      await recheck();
    while (!more) {
      // A policy changes once per round. The next check looks at what it says now.
      const changed = new Set<string>();
      let waiting = false;
      for (const [index, row] of inOrder(batch.data.rows)) {
        if ([recorded, settled, failed].some((done) => done.has(index))) continue;
        const reason = choose(row, index, batch.data.name);
        if (!reason) continue;
        const term = row.policyId
          ? await repository.get(actor.tenantId, "policies", row.policyId)
          : null;
        if (isRecorded(row)) {
          settled.add(index);
          const next = row.recorded?.termId;
          if (term) keep([term]);
          if (next && next !== term?.id) {
            const renewed = await repository.get(actor.tenantId, "policies", next);
            if (renewed) keep([renewed]);
          }
          continue;
        }
        const behind = !!row.policyId && changed.has(row.policyId);
        const plan = behind ? null : recordingPlan(row, term);
        if (plan && !rule && found.data.rows[index].policyId !== row.policyId) {
          failed.set(index, "The policy changed. Review the insured before recording this change.");
          continue;
        }
        if (!plan) {
          if (
            row.recordable &&
            row.status === "exception" &&
            term &&
            !term.archivedAt &&
            (behind || idle < PATIENCE)
          )
            waiting = true;
          else
            failed.set(
              index,
              row.issues[0] ?? "Check this change before recording it.",
            );
          continue;
        }
        if (
          plan.kind === "renewal" && plan.term.data.coverages.length &&
          (rule || !coverageChecked || plan.term.version !== found.data.rows[index].policyVersion)
        ) {
          failed.set(index, "Review this renewal individually and check the coverages against the declarations.");
          continue;
        }
        if (Date.now() > deadline) {
          more = true;
          break;
        }
        const command = {
          ...recordingCommand(
            plan,
            row.fact,
            row.fact.kind === "renewal" ? await renewalRate(plan.term) : null,
          ),
          reason,
        };
        try {
          // A second account can acquire this number without changing the original
          // policy's version. Recheck even a previously saved, ready download.
          const { sequence, results: [fresh] } = await matchChanges(repository, actor.tenantId, [row.fact]);
          if (!fresh.recordable || fresh.policyId !== plan.term.id || fresh.policyVersion !== plan.term.version)
            throw new AmsError(409, "stale_record", "Recheck this change against the current policies.");
          const result = await service.recordCarrierChange(actor, {
            id: repeatableId({ batch: batch.id, index, command }),
            ...command,
          } satisfies AmsCommand, sequence, changeReservation(row.fact, plan.term.id, sha256, index));
          keep(result.records);
          recorded.add(index);
          unsaved = true;
          changed.add(plan.term.id);
        } catch (error) {
          if (!(error instanceof AmsError) || error.status >= 500) throw error;
          if (error.code === "stale_record" && idle < PATIENCE) waiting = true;
          else failed.set(index, error.message);
        }
      }
      if (!changed.size && !waiting) break;
      idle = changed.size ? 0 : idle + 1;
      await recheck();
      unsaved = false;
    }
  } catch (error) {
    // What was saved before the failure still shows on the file.
    if (unsaved) await recheck().catch(() => {});
    throw error;
  }
  return {
    batch,
    records: [...records.values()],
    recorded: [...recorded, ...settled].sort((a, b) => a - b),
    failed: [...failed]
      .sort(([a], [b]) => a - b)
      .map(([index, message]) => ({ index, message })),
    more,
  };
}
