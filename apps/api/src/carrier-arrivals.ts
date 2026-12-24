import { randomUUID } from "node:crypto";
import {
  changeFiles,
  isPdf,
  readChangeFile,
  readChanges,
  recordedByRule,
  recordingSource,
  splitChangeFile,
  type AmsActor,
  type ChangeKind,
} from "@openams/contracts";
import { Al3Error } from "@openams/contracts/al3-preview";
import {
  changeFile,
  isChangeFile,
  isDownload,
  media,
  pathFor,
  type DownloadDependencies,
} from "./carrier-files.js";
import { changesId } from "./carrier-reconciliation.js";
import { readFacts } from "./carrier-documents.js";
import { recordChanges } from "./carrier-recording.js";
import type { ArrivalReading, CarrierFile, PendingWork } from "./carrier-store.js";
import { fileHash } from "./files.js";
import { AmsError } from "./repository.js";
import { AmsService } from "./service.js";

/** An upload waits this long for its changes. The scheduled run goes on with the rest. */
const UPLOAD_MS = 10_000;
const NAMES: Record<ChangeKind, string> = {
  endorsement: "endorsements",
  cancellation: "cancellations",
  renewal: "renewals",
  reinstatement: "reinstatements",
  new_business: "new business",
};
/** Saved by the agency's own rules. No person is named as having done it. */
const ruleActor = (tenantId: string): AmsActor => ({
  tenantId,
  userId: "ams_downloads",
  name: "Download rules",
  role: "admin",
});
/** Someone else changed the records during the check. The next run looks again. */
const passing = (error: AmsError) =>
  error.code === "change_snapshot" || error.code === "stale_record";

/** Goes on with one agency's downloads without a request, for the scheduled run. */
export function downloadRun(deps: DownloadDependencies) {
  if (!deps.carrierFiles) return null;
  const { proceed } = carrierArrivals(
    deps,
    () =>
      new AmsService({
        repository: deps.repository(),
        members: deps.members,
        timeZone: deps.timeZone,
        changeFile: (actor, sha256) => changeFile(deps, actor, sha256),
      }),
  );
  return (tenantId: string, deadline: number) => proceed(tenantId, deadline);
}

/**
 * What OpenAMS does by itself with a download the agency asked it to read on arrival:
 * read it, check it against the policies and record what the agency's rules allow. All of
 * it is off unless a manager turns it on. The receipt stands whatever happens here.
 */
export function carrierArrivals(
  deps: DownloadDependencies,
  service: () => AmsService,
) {
  const store = deps.carrierFiles!.store;
  const rulesOf = async (tenant: string) =>
    (await deps.repository().get(tenant, "workspace", "agency"))?.data
      .downloadRules;

  /** Saves the parts a received file was read or split into, and says what came of it. */
  async function saveParts(
    actor: AmsActor,
    origin: string,
    parts: { name: string; csv: string; unread?: number }[],
    pending: PendingWork,
  ) {
    const { tenantId } = actor;
    const files: string[] = [];
    for (const part of parts) {
      const body = Buffer.from(part.csv);
      const sha256 = fileHash(body);
      await deps.files.put(pathFor(tenantId, sha256), body, media);
      await store.put(tenantId, {
        sha256,
        name: part.name,
        bytes: body.length,
        source: "reader",
        origin,
        checkedTogether: true,
        receivedAt: new Date().toISOString(),
        receivedBy: actor.userId,
        pending,
        ...(part.unread && { unread: part.unread }),
        reviewedAt: null,
        reviewedBy: null,
      });
      // Someone may have saved the same changes by hand, and not checked them yet.
      if (pending === "check") {
        const saved = await store.get(tenantId, sha256);
        if (saved?.pending === "manager")
          await store.mark(tenantId, sha256, { pending });
      }
      files.push(sha256);
    }
    return files;
  }

  async function readDownload(
    actor: AmsActor,
    file: { sha256: string },
    bytes: Buffer,
  ) {
    const saved = await store.layout(actor.tenantId);
    if (!saved?.onArrival) return;
    const reading: ArrivalReading = {
      at: new Date().toISOString(),
      layout: saved.layout.name,
      changes: 0,
      unread: 0,
      files: [],
    };
    try {
      const rows = readChanges(bytes, saved.layout, file.sha256);
      const parts = changeFiles(file.sha256, rows);
      reading.files = await saveParts(actor, file.sha256, parts, "check");
      reading.changes = parts.reduce((sum, part) => sum + part.changes, 0);
      reading.unread = rows.length - reading.changes;
    } catch (error) {
      if (!(error instanceof Al3Error)) throw error;
      reading.problem = error.message;
    }
    await store.annotate(actor.tenantId, file.sha256, reading);
    if (reading.unread || reading.problem)
      await store.mark(actor.tenantId, file.sha256, {
        unread: reading.unread || 1,
      });
  }

  /** A change file from a paired sender is checked by itself once a rule could use it. */
  async function takeChanges(
    actor: AmsActor,
    file: { sha256: string; name: string; source: CarrierFile["source"] },
    bytes: Buffer,
  ) {
    const { tenantId } = actor;
    const automatic =
      file.source !== "manual" &&
      Object.values((await rulesOf(tenantId)) ?? {}).includes("record");
    const pending = automatic ? "check" : "manager";
    const text = new TextDecoder("utf-8").decode(bytes);
    const problems = (csv: string) =>
      readChangeFile(csv).filter((row) => !row.fact).length;
    let unread: number;
    try {
      unread = problems(text);
    } catch {
      // Not a change file inside. Opening it says why.
      return store.mark(tenantId, file.sha256, { pending: "manager" });
    }
    const parts = splitChangeFile(text);
    if (!parts.length)
      return store.mark(tenantId, file.sha256, {
        pending,
        ...(unread && { unread }),
      });
    const rows = parts.at(-1)!.last;
    const split = parts.map(({ first, last, csv }) => ({
      name: `${file.name.replace(/\.changes\.csv$/i, "").slice(0, 150)}-rows-${first}-${last}.changes.csv`,
      csv,
      unread: problems(csv),
    }));
    const files = await saveParts(actor, file.sha256, split, pending);
    await store.annotate(tenantId, file.sha256, {
      at: new Date().toISOString(),
      layout: "",
      split: true,
      changes: rows,
      unread: 0,
      files,
    });
    await store.mark(tenantId, file.sha256, { pending: "done" });
  }

  /**
   * Checks the files that are waiting for it, oldest first, and records what the rules
   * allow. Safe to repeat or to run twice at once.
   */
  async function proceed(
    tenantId: string,
    deadline: number,
    checker = ruleActor(tenantId),
  ) {
    const done = { checked: 0, recorded: 0, more: false };
    if (deps.demo?.info(tenantId)) return done;
    const work = (await store.open(tenantId)).filter(
      ({ pending }) => pending === "check" || pending === "rules",
    );
    if (!work.length) return done;
    const rules = await rulesOf(tenantId);
    const chosen = Object.values(rules ?? {}).includes("record");
    for (const { sha256, pending } of work) {
      if (Date.now() > deadline) return { ...done, more: true };
      const mark = (next: PendingWork) =>
        store.mark(tenantId, sha256, { pending: next });
      try {
        if (pending === "check") {
          const id = changesId(sha256);
          if (!(await deps.repository().get(tenantId, "carrierchanges", id))) {
            await service().execute(checker, {
              id: randomUUID(),
              kind: "carrierchanges",
              action: "carrier.reconcile",
              data: { sha256 },
            });
            done.checked++;
          }
          await mark(chosen ? "rules" : "done");
        }
        if (chosen) {
          const result = await recordChanges({
            service: service(),
            repository: deps.repository(),
            actor: ruleActor(tenantId),
            sha256,
            rule: true,
            deadline,
            choose: (row, index, name) =>
              recordedByRule(row, rules)
                ? `${recordingSource(name, row, index)}. Recorded by the agency's rule for ${NAMES[row.fact.kind]}.`
                : null,
          });
          done.recorded += result.recorded.length;
          if (result.more) return { ...done, more: true };
        }
        await mark("done");
      } catch (error) {
        if (!(error instanceof AmsError) || error.status >= 500) throw error;
        if (!passing(error)) await mark(pending === "check" ? "manager" : "done");
      }
    }
    return done;
  }

  return {
    proceed,
    /** Takes in a file that was just received. Never fails the delivery. */
    async receive(
      actor: AmsActor,
      file: { sha256: string; name: string; source: CarrierFile["source"] },
      bytes: Buffer,
    ) {
      try {
        const known = await store.get(actor.tenantId, file.sha256);
        // A resend of a file that was already taken in adds nothing.
        if (known?.reading || known?.pending) return;
        if (isDownload(file.name)) await readDownload(actor, file, bytes);
        else if (isChangeFile(file.name)) await takeChanges(actor, file, bytes);
        else if (isPdf(file.name)) {
          // Listed for filing even if reading it fails.
          await store.mark(actor.tenantId, file.sha256, { pending: "file" });
          await readFacts(store, actor.tenantId, file, bytes);
          return;
        } else return;
        await proceed(actor.tenantId, Date.now() + UPLOAD_MS, actor);
      } catch {
        // The original is stored and receipted. The scheduled run goes on with work that
        // was noted, and a manager can always open the file and read it by hand.
      }
    },
  };
}
