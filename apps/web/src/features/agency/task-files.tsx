import {
  createContext,
  useContext,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from "react";
import { AmsDocumentSchema } from "@openams/contracts";
import { Paperclip } from "lucide-react";
import { DOCUMENT_TYPES, useFileTypes } from "../photo-types";
import { sameAccount } from "./account-identity-model";
import { useAccountCommand } from "./account-command";
import {
  request,
  human,
  AgencyRequestError,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";

type Upload = { file: File; commandId: string; category: string };
type Attempt = Upload & { uploading: boolean };
type Attempts = Map<string, Attempt>;
const TaskUploads = createContext<
  [Attempts, Dispatch<SetStateAction<Attempts>>] | null
>(null);

// The enclosing workspace remounts on agency, user or role changes. Keep files
// in memory only, independent of dialogs and account history reloads.
export function TaskUploadProvider({ children }: { children: ReactNode }) {
  const value = useState<Attempts>(() => new Map());
  return <TaskUploads.Provider value={value}>{children}</TaskUploads.Provider>;
}

function useTaskUpload(taskId: string, accountId?: string) {
  const store = useContext(TaskUploads);
  if (!store) throw new Error("Task files require a workspace.");
  const [attempts, update] = store;
  const key = JSON.stringify([taskId, accountId]);
  function hold(attempt: Upload, state: "uploading" | "retry" | "clear") {
    update((current) => {
      const previous = current.get(key);
      if (previous && previous.commandId !== attempt.commandId) return current;
      const next = new Map(current);
      if (state === "clear") next.delete(key);
      else next.set(key, { ...attempt, uploading: state === "uploading" });
      return next;
    });
  }
  return { pending: attempts.get(key), hold };
}

export function TaskFiles({
  task,
  book,
  accountId,
  session,
  open,
  saved,
  readOnly,
}: {
  task: AmsRecord<"tasks">;
  book: Book;
  accountId?: string;
  session: AgencySession;
  open: (record: AmsRecord) => void;
  saved: (records: AmsRecord[]) => void;
  readOnly: boolean;
}) {
  const mutation = useAccountCommand(saved);
  const accept = useFileTypes(DOCUMENT_TYPES);
  const [category, choose] = useState("correspondence");
  const { pending, hold } = useTaskUpload(task.id, accountId);
  const uploading = pending?.uploading;
  const [error, fail] = useState("");
  const ids = task.data.documentIds || [];
  const docs = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (d) => !d.archivedAt && sameAccount(book, d.data.accountId, accountId),
  );
  const available = docs.filter((d) => !ids.includes(d.id));
  const writable =
    !readOnly &&
    !task.archivedAt &&
    task.data.status !== "done" &&
    session.writableKinds.includes("tasks");
  const busy = mutation.busy || mutation.uncertain || uploading || !!pending;
  async function link(documentIds: string[]) {
    fail("");
    return mutation.run(() => ({
      id: crypto.randomUUID(),
      action: "update",
      kind: "tasks",
      recordId: task.id,
      expectedVersion: task.version,
      reason: "",
      data: { documentIds },
    }));
  }
  async function add(attempt: Upload) {
    const { file, commandId, category } = attempt;
    hold(attempt, "uploading");
    fail("");
    try {
      const query = new URLSearchParams({
        commandId,
        category,
      });
      const result = await request<{ records: AmsRecord[] }>(
        `accounts/${accountId}/documents?${query}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "x-file-name": encodeURIComponent(file.name),
          },
          body: file,
        },
      );

      const doc = result.records.find((r) => r.kind === "documents");
      if (!doc) throw new Error("Check account files before uploading again.");
      saved(result.records);
      hold(attempt, "clear");
      if (!ids.includes(doc.id) && !(await link([...ids, doc.id])))
        fail("Upload saved to account files. The task link is unconfirmed.");
    } catch (e) {
      // A lost response can follow a committed upload. Replay its exact command.
      if (
        !(e instanceof AgencyRequestError) ||
        e.status >= 500 ||
        e.status === 408
      ) {
        hold(attempt, "retry");
        return;
      }
      hold(attempt, "clear");
      fail(
        e instanceof Error
          ? e.message
          : "Check account files before uploading again.",
      );
    }
  }
  if (!accountId && !writable) return null;
  return (
    <section
      className="agency-follow-up task-files"
      aria-label="Task attachments"
    >
      <div className="account-section-heading">
        <h2>
          <Paperclip size={16} /> Attachments ({ids.length})
        </h2>
      </div>
      {!accountId ? (
        <p>
          Files require an account. Create the task from an account to attach
          files.
        </p>
      ) : (
        <>
          {ids.map((id) => {
            const doc = docs.find((d) => d.id === id);
            return (
              <div key={id} className="task-file-row">
                {doc ? (
                  <button
                    className="account-text-button"
                    onClick={() => open(doc)}
                  >
                    {doc.data.name}
                  </button>
                ) : (
                  <span>File unavailable</span>
                )}
                {writable && (
                  <button
                    disabled={busy}
                    className="account-text-button"
                    aria-label={"Unlink " + (doc?.data.name || "file")}
                    onClick={() => void link(ids.filter((i) => i !== id))}
                  >
                    Unlink
                  </button>
                )}
              </div>
            );
          })}
          {writable && ids.length < 10 ? (
            <details className="task-file-add">
              <summary className="agency-button">Add file</summary>
              <select
                aria-label="Link account file"
                disabled={busy || !available.length}
                value=""
                onChange={(e) => void link([...ids, e.target.value])}
              >
                <option value="" disabled>
                  {available.length
                    ? "Link account file…"
                    : "No other account files"}
                </option>
                {available.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.data.name}
                  </option>
                ))}
              </select>
              {session.writableKinds.includes("documents") && (
                <>
                  <label>
                    Upload category
                    <select
                      value={pending?.category ?? category}
                      disabled={busy}
                      onChange={(e) => choose(e.target.value)}
                    >
                      {AmsDocumentSchema.shape.category
                        .removeDefault()
                        .options.map((c) => (
                          <option key={c} value={c}>
                            {human(c)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Upload to account and attach
                    <input
                      type="file"
                      accept={accept}
                      disabled={busy}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f)
                          void add({
                            file: f,
                            category,
                            commandId: crypto.randomUUID(),
                          });
                      }}
                    />
                  </label>
                </>
              )}
            </details>
          ) : (
            <small>
              {ids.length === 10
                ? "10-file limit reached."
                : !ids.length
                  ? "No attachments"
                  : ""}
            </small>
          )}
          {ids.length > 0 && writable && <small>Unlinking keeps the file on the account.</small>}
          {uploading && <p role="status">Uploading…</p>}
          {(mutation.error || error) && (
            <p role="alert">
              {error} {mutation.error}
            </p>
          )}
          {pending && !uploading && (
            <>
              <p role="alert" style={{ overflowWrap: "anywhere" }}>
                Upload unconfirmed for {pending.file.name}. Retry here before
                reloading this page.
              </p>
              <div className="task-file-row">
                <button
                  className="agency-button"
                  disabled={
                    !writable ||
                    !session.writableKinds.includes("documents") ||
                    ids.length >= 10
                  }
                  onClick={() => void add(pending)}
                >
                  Retry upload
                </button>
                <button
                  className="account-text-button"
                  onClick={() => {
                    hold(pending, "clear");
                    fail("Check account files before starting another upload.");
                  }}
                >
                  Cancel retry
                </button>
              </div>
            </>
          )}
          {mutation.uncertain && (
            <button
              className="agency-button"
              onClick={() => {
                fail("");
                void mutation.retry();
              }}
            >
              Retry link change
            </button>
          )}
        </>
      )}
    </section>
  );
}
