import type { ChangeResult } from "@openams/contracts";
import { AgencyRequestError, request, type AmsRecord } from "./model";
import type { Batch } from "./carrier-change-model";

type Row = { index: number; note: string; coverageChecked?: true };
type Answer = {
  batch: Batch;
  records: AmsRecord[];
  recorded: number[];
  failed: { index: number; message: string }[];
  /** Time ran out before every row was tried. */
  more: boolean;
};
export type Outcome = {
  recorded: ChangeResult[];
  failed: { row: ChangeResult; index: number; message: string }[];
};
/** The save may or may not have happened. */
export const unconfirmed = (e: unknown) =>
  !(e instanceof AgencyRequestError) || e.status >= 500 || e.status === 408;

/**
 * Records checked rows of one file on their policies. The server saves each as an
 * ordinary policy change and checks the file again. A request can be repeated: a change
 * that was saved before its answer was lost is found, never saved twice.
 */
export async function recordRows(
  file: Batch,
  rows: Row[],
  saved: (records: AmsRecord[]) => void,
  progress?: (count: number) => void,
): Promise<Outcome> {
  let batch = file;
  let left = rows;
  const recorded = new Set<number>();
  const failed = new Map<number, string>();
  const send = () =>
    request<Answer>(`carrier-files/${batch.data.sha256}/record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: batch.version, rows: left }),
    });
  while (left.length) {
    const answer = await send().catch((error: unknown) => {
      if (!unconfirmed(error)) throw error;
      return send();
    });
    batch = answer.batch;
    saved([...answer.records.filter((r) => r.id !== batch.id), batch]);
    answer.recorded.forEach((index) => recorded.add(index));
    answer.failed.forEach(({ index, message }) => failed.set(index, message));
    progress?.(recorded.size);
    const next = left.filter(
      ({ index }) => !recorded.has(index) && !failed.has(index),
    );
    if (!answer.more || next.length === left.length) {
      // Never leave a chosen row without an answer.
      next.forEach(({ index }) =>
        failed.set(index, "Not recorded yet. Try this one again."),
      );
      break;
    }
    left = next;
  }
  return {
    recorded: [...recorded].map((index) => batch.data.rows[index]),
    failed: [...failed].map(([index, message]) => ({
      row: batch.data.rows[index],
      index,
      message,
    })),
  };
}
/** What to tell the person when a request to record failed. */
export const recordProblem = (e: unknown) =>
  unconfirmed(e)
    ? "The save could not be confirmed. Try again: a change that was already recorded is never recorded twice."
    : e instanceof AgencyRequestError && e.code === "stale_record"
      ? "This file was checked again by someone else. Refresh the page and review what is left."
      : e instanceof Error
        ? e.message
        : "The save failed.";
