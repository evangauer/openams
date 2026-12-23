import type { RequestHandler } from "express";
import { OAuth2Client } from "google-auth-library";
import { FieldPath, type Firestore } from "firebase-admin/firestore";
import type { downloadRun } from "../carrier-arrivals.js";
import { readWaitingDocuments } from "../document-text.js";
import { recognizeWaitingScans } from "../scan-reader.js";
import type { AmsFiles } from "../files.js";
import type { AmsRepository } from "../repository.js";
import type { AmsService } from "../service.js";

/**
 * Cloud Scheduler calls the reminder run with a Google-signed OIDC ID token minted for
 * a dedicated service account. Only that service account, with that audience, passes.
 * The status API reuses this check with its own service account and audience.
 * Refusals answer 404, like a route that's switched off, so an outsider can't tell which
 * operator features a deployment has enabled.
 */
export function createSchedulerAuthorization(options: {
  serviceAccount: string | undefined;
  audience: string | undefined;
  client?: Pick<OAuth2Client, "verifyIdToken">;
  /** @deprecated Refusals are now a plain 404; kept so existing callers compile. */
  errorCode?: string;
}): RequestHandler {
  const client = options.client ?? new OAuth2Client();
  return async (request, response, next) => {
    const refuse = () => response.status(404).json({ error: "not_found" });
    const { serviceAccount, audience } = options;
    if (!serviceAccount || !audience) return refuse();
    const token = request.header("authorization")?.match(/^Bearer ([^\s]+)$/)?.[1];
    if (!token) return refuse();
    try {
      const ticket = await client.verifyIdToken({ idToken: token, audience });
      const payload = ticket.getPayload();
      if (
        !payload ||
        payload.email !== serviceAccount ||
        payload.email_verified !== true ||
        (payload.iss !== "https://accounts.google.com" &&
          payload.iss !== "accounts.google.com")
      )
        return refuse();
      next();
    } catch {
      refuse();
    }
  };
}

interface Agencies {
  db: Firestore;
  /** False while an agency's changes are paused. Its work waits until they are not. */
  serves: (tenantId: string) => Promise<boolean>;
}
/**
 * Visits every agency within a time budget, fairly: a run that runs out of time records
 * where it stopped, so the next run starts there instead of at the first agency again.
 * One that fails never holds up the others. The next run tries it again.
 */
async function visitAgencies(
  input: Agencies & {
    /** What a visit does, for the log. */
    work: string;
    cursor: string;
    deadline: number;
    visit: (tenantId: string) => Promise<void>;
  },
) {
  const { db, deadline } = input;
  const cursorRef = db.collection("identity_limits").doc(input.cursor);
  const saved = (await cursorRef.get()).get("after");
  const start = typeof saved === "string" ? saved : null;
  let agencies = 0;
  let failed = 0;
  let incomplete = false;
  let resumeAfter: string | null = null;
  // Two sweeps: from the saved position to the end, then from the beginning up to it.
  const sweeps: { after: string | null; until: string | null }[] = start
    ? [{ after: start, until: null }, { after: null, until: start }]
    : [{ after: null, until: null }];
  outer: for (const sweep of sweeps) {
    let cursor = sweep.after;
    for (;;) {
      let query = db
        .collection("identity_agencies")
        .orderBy(FieldPath.documentId())
        .select()
        .limit(200);
      if (cursor) query = query.startAfter(cursor);
      const page = await query.get();
      for (const agency of page.docs) {
        if (sweep.until && agency.id > sweep.until) break;
        if (Date.now() > deadline) {
          incomplete = true;
          break outer;
        }
        try {
          if (await input.serves(agency.id)) {
            agencies += 1;
            await input.visit(agency.id);
          }
        } catch (error) {
          failed += 1;
          // The class and code only: messages and stacks can carry record contents.
          const { name = typeof error, code = "" } = Object(error);
          console.error(`${input.work} failed for agency ${agency.id}: ${name} ${code}`.trim());
        }
        resumeAfter = agency.id;
      }
      if (page.size < 200) break;
      cursor = page.docs[page.docs.length - 1]!.id;
    }
  }
  // Out of time: start after the last agency served. Finished: start from the beginning.
  // (Out of time before serving anyone: keep the saved position.)
  await cursorRef.set({ after: incomplete ? (resumeAfter ?? start) : null, updatedAt: new Date() });
  return { agencies, failed, incomplete };
}

/** Processes due reminders: each agency gets at most `roundsPerAgency` batches per pass. */
export async function runRemindersForAllAgencies(
  input: Agencies & {
    service: () => Pick<AmsService, "processDueReminders">;
    budgetMs?: number;
    roundsPerAgency?: number;
  },
) {
  const roundsPerAgency = input.roundsPerAgency ?? 3;
  const deadline = Date.now() + (input.budgetMs ?? 240_000);
  let processed = 0;
  let conflicts = 0;
  const { agencies, failed, incomplete } = await visitAgencies({
    ...input,
    work: "Reminders and renewals",
    cursor: "reminders_cursor",
    deadline,
    visit: async (tenantId) => {
      for (let round = 0; round < roundsPerAgency; round += 1) {
        const result = await input.service().processDueReminders(tenantId, undefined, deadline);
        processed += Number(result.processed ?? 0);
        conflicts += Number(result.conflicts ?? 0);
        if (!result.more || Date.now() > deadline) break;
      }
    },
  });
  return { agencies, processed, conflicts, failed, incomplete };
}

/** Goes on with downloads each agency asked OpenAMS to check or record by itself. */
export async function runDownloadsForAllAgencies(
  input: Agencies & {
    proceed: NonNullable<ReturnType<typeof downloadRun>>;
    deadline: number;
  },
) {
  const total = { checked: 0, recorded: 0 };
  await visitAgencies({
    ...input,
    work: "Carrier downloads",
    cursor: "downloads_cursor",
    visit: async (tenantId) => {
      const { checked, recorded } = await input.proceed(tenantId, input.deadline);
      total.checked += checked;
      total.recorded += recorded;
    },
  });
  return total;
}

/**
 * Reads the text inside filed PDFs for search, a few files per agency at a time, and goes
 * round again while there is time and something was read. With `scans`, the rest of the
 * time goes to recognizing scanned pages the same way.
 */
export async function readDocumentsForAllAgencies(
  input: Agencies & {
    repository: AmsRepository;
    files: AmsFiles;
    deadline: number;
    scans?: boolean;
  },
) {
  const { db, serves, repository, files, deadline } = input;
  const rounds = async (
    work: string,
    cursor: string,
    turn: (tenantId: string) => Promise<number>,
  ) => {
    let done = 0;
    let before: number;
    do {
      before = done;
      await visitAgencies({
        db,
        serves,
        work,
        cursor,
        deadline,
        visit: async (tenantId) => {
          done += await turn(tenantId);
        },
      });
    } while (done > before && Date.now() < deadline);
    return done;
  };
  const read = await rounds("Reading files for search", "documents_cursor", (tenantId) =>
    readWaitingDocuments({ repository, files, tenantId, deadline, limit: 10 }),
  );
  const pages = input.scans
    ? await rounds("Recognizing scans", "scans_cursor", (tenantId) =>
        recognizeWaitingScans({ repository, files, tenantId, deadline, limit: 1 }),
      )
    : 0;
  return { read, pages };
}
