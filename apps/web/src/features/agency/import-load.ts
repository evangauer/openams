// Checks and imports a file of any size in parts the server accepts. Nothing is saved by
// the check. Every part can be sent again: the server keeps what it already has.
import type { ImportKind } from "./import-csv";
import { importParts, type ImportFileRow } from "./import-rows";
import { AgencyRequestError } from "./model";

interface Plan {
  fingerprint: string;
  premiumCents: number;
  rows: { line: number; identity: string; status: RowStatus; message: string }[];
}
interface Applied {
  stopped: boolean;
  created: number;
  outcomes: { line: number; status: "created" | "existing" | "error"; message: string }[];
}
type RowStatus = "ready" | "existing" | "error";
export interface CheckedRow {
  line: number;
  identity: string;
  status: RowStatus;
  message: string;
}
export interface ImportCheck {
  kind: ImportKind;
  source: string;
  rows: CheckedRow[];
  parts: { rows: ImportFileRow[]; fingerprint: string }[];
  ready: number;
  existing: number;
  errors: number;
  premiumCents: number;
}
export interface ImportOutcome {
  status: "created" | "existing" | "error";
  message: string;
}
export interface ImportSender {
  post: <T>(path: string, body: unknown) => Promise<T>;
  /** Rows answered so far. */
  progress: (done: number) => void;
  /** Waits before trying again. */
  wait: (ms: number) => Promise<void>;
}

const count = (rows: { status: string }[], status: string) =>
  rows.filter((row) => row.status === status).length;

/** Whether the server can be asked again: it was busy, or nobody heard the answer. */
const passing = (error: unknown) =>
  error instanceof AgencyRequestError
    ? [408, 429, 500, 502, 503, 504].includes(error.status) ||
      error.code === "import_in_progress"
    : !(error instanceof Error && error.name === "AbortError");
const WAITS = [1_000, 3_000, 10_000, 20_000];
async function patiently<T>(work: () => Promise<T>, wait: ImportSender["wait"]) {
  for (const ms of WAITS)
    try {
      return await work();
    } catch (error) {
      if (!passing(error)) throw error;
      const limited = error instanceof AgencyRequestError && error.status === 429;
      await wait(limited ? Math.max(ms, 10_000) : ms);
    }
  return work();
}

const body = (
  { kind, source }: { kind: ImportKind; source: string },
  rows: ImportFileRow[],
) => ({
  kind,
  source,
  rows: rows.map((row) => row.values),
  lines: rows.map((row) => row.line),
});

/** A dry run of the whole file. */
export async function checkImport(
  kind: ImportKind,
  source: string,
  rows: ImportFileRow[],
  { post, progress, wait }: ImportSender,
): Promise<ImportCheck> {
  const checked: CheckedRow[] = rows.flatMap(({ line, identity, problem }) =>
    problem ? [{ line, identity, status: "error", message: problem }] : [],
  );
  const parts: ImportCheck["parts"] = [];
  let premiumCents = 0;
  progress(checked.length);
  for (const part of importParts(rows.filter((row) => !row.problem))) {
    const plan = await patiently(
      () => post<Plan>("import/validate", body({ kind, source }, part)),
      wait,
    );
    parts.push({ rows: part, fingerprint: plan.fingerprint });
    premiumCents += plan.premiumCents;
    for (const { line, identity, status, message } of plan.rows)
      checked.push({ line, identity, status, message });
    progress(checked.length);
  }
  checked.sort((a, b) => a.line - b.line);
  return {
    kind,
    source,
    rows: checked,
    parts,
    ready: count(checked, "ready"),
    existing: count(checked, "existing"),
    errors: count(checked, "error"),
    premiumCents,
  };
}

/**
 * Imports what the check found ready and leaves out its errors. `outcomes` fills in as
 * answers arrive, so an import that was stopped or cut off carries on from there.
 */
export async function runImport(
  check: ImportCheck,
  outcomes: Map<number, ImportOutcome>,
  { post, progress, wait }: ImportSender,
  stopping: () => boolean,
) {
  const status = new Map(check.rows.map((row) => [row.line, row.status]));
  const record = (applied: Applied["outcomes"]) => {
    for (const { line, status: found, message } of applied) {
      // Found on a second try: the first one saved it and its answer was lost.
      const earlier = found === "existing" && status.get(line) === "ready";
      outcomes.set(line, {
        status: earlier ? "created" : found,
        message: earlier ? "Imported." : message,
      });
    }
    progress(outcomes.size);
  };
  for (const part of check.parts) {
    if (stopping()) return;
    let rows = part.rows.filter(({ line }) => status.get(line) !== "error");
    if (rows.every(({ line }) => status.get(line) === "existing")) {
      const known = new Map(check.rows.map((row) => [row.line, row.message]));
      record(
        rows.map(({ line }) => ({
          line,
          status: "existing",
          message: known.get(line) ?? "",
        })),
      );
      continue;
    }
    if (rows.every(({ line }) => outcomes.has(line))) continue;
    let fingerprint =
      rows.length === part.rows.length ? part.fingerprint : null;
    // Each turn answers for more rows, or the import gives up.
    for (let idle = 0; idle < WAITS.length && rows.length; ) {
      if (!fingerprint) {
        const plan = await patiently(
          () => post<Plan>("import/validate", body(check, rows)),
          wait,
        );
        // Something changed in the agency since the check.
        const changed = new Map(
          plan.rows
            .filter((row) => row.status === "error")
            .map((row) => [row.line, row.message]),
        );
        for (const [line, message] of changed)
          outcomes.set(line, { status: "error", message });
        rows = rows.filter(({ line }) => !changed.has(line));
        if (changed.size) continue;
        fingerprint = plan.fingerprint;
      }
      const input = body(check, rows);
      let applied: Applied;
      try {
        applied = await patiently(
          () => post<Applied>("import/apply", { input, fingerprint }),
          wait,
        );
      } catch (error) {
        if (
          !(error instanceof AgencyRequestError) ||
          error.code !== "import_invalid"
        )
          throw error;
        fingerprint = null;
        idle++;
        continue;
      }
      if (!applied.stopped) {
        record(applied.outcomes);
        rows = [];
        break;
      }
      // Rows without a sure answer are asked about again with the rest.
      record(applied.outcomes.filter((row) => row.status !== "error"));
      idle = applied.created ? 0 : idle + 1;
      if (!applied.created) await wait(WAITS[idle - 1]);
    }
    if (rows.length)
      throw new Error(
        "The server stopped before finishing. Rows already saved are kept.",
      );
  }
}

export const importTotals = (
  check: ImportCheck,
  outcomes: ReadonlyMap<number, ImportOutcome>,
) => {
  const rows = [...outcomes.values()];
  return {
    created: count(rows, "created"),
    existing: count(rows, "existing"),
    errors: count(rows, "error"),
    leftOut: check.errors,
    total: check.ready + check.existing,
    complete: rows.length === check.ready + check.existing,
  };
};
