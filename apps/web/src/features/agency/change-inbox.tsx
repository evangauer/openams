"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { dateLabel, request } from "./model";
import {
  arrivalSummary,
  changePath,
  type Arrival,
  type Batch,
} from "./carrier-change-model";
import { message, Original } from "./change-source";
import type { Document } from "./document-model";
import { FileDocuments } from "./file-documents";
import type { OpportunityProps } from "./opportunities";

type FileInfo = {
  name: string;
  sha256: string;
  receivedAt: string;
  /** Rows or transactions that could not be read and nobody has looked at yet. */
  unread?: number;
  reading?: Arrival;
};
type Open = { waiting: FileInfo[]; unread: FileInfo[]; documents: Document[] };

/** Everything that still needs somebody, however long ago it arrived. */
export function OpenFiles(props: Pick<OpportunityProps, "book" | "saved"> & {
  batches: Batch[];
  navigate: (path: string) => void;
  check: (hash: string) => Promise<boolean>;
  locked: boolean;
}) {
  const [open, show] = useState<Open>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    request<Open>("carrier-files/open", { signal: abort.signal })
      .then((result) => {
        if (!abort.signal.aborted) show(result);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(message(e));
      });
    return () => abort.abort();
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!open) return <p role="status">Checking for new files…</p>;
  return (
    <>
      <NewFiles {...props} waiting={open.waiting} />
      <NotRead
        files={open.unread}
        navigate={props.navigate}
        done={(sha256) =>
          show({
            ...open,
            unread: open.unread.filter((file) => file.sha256 !== sha256),
          })
        }
      />
      <FileDocuments
        files={open.documents}
        book={props.book}
        saved={props.saved}
        done={(filed) =>
          show({
            ...open,
            documents: open.documents.filter(
              ({ sha256 }) => !filed.includes(sha256),
            ),
          })
        }
      />
    </>
  );
}

/** What a file holds that OpenAMS could not read. A person looks at the original. */
function NotRead({
  files,
  navigate,
  done,
}: {
  files: FileInfo[];
  navigate: (path: string) => void;
  done: (sha256: string) => void;
}) {
  const [busy, wait] = useState("");
  const [error, setError] = useState("");
  if (!files.length) return null;
  async function review(sha256: string) {
    wait(sha256);
    setError("");
    try {
      await request(`carrier-files/${sha256}/review`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      done(sha256);
    } catch (e) {
      setError(message(e));
    } finally {
      wait("");
    }
  }
  return (
    <section className="dr-panel" aria-label="Not read">
      <div>
        <h2>
          Not read <small>{files.length}</small>
        </h2>
        <p>
          Parts of these files could not be read, so nothing is recorded for
          them. Look at each original, enter by hand what matters, then mark the
          file reviewed.
        </p>
      </div>
      {files.map((file) => {
        const changes = /\.changes\.csv$/i.test(file.name);
        const n = file.unread ?? 0;
        return (
          <div key={file.sha256} className="dr-between">
            <span>
              <strong>
                <bdi>{file.name}</bdi>
              </strong>
              <small>
                Received {dateLabel(file.receivedAt)} ·{" "}
                {file.reading?.problem
                  ? arrivalSummary(file.reading)
                  : `${n} ${changes ? (n === 1 ? "row" : "rows") : n === 1 ? "transaction" : "transactions"} not read`}
              </small>
            </span>
            <div className="dr-actions">
              <Original name={file.name} sha256={file.sha256} />
              <button
                type="button"
                className="agency-button"
                onClick={() =>
                  navigate(
                    changes
                      ? changePath(file.sha256)
                      : changePath("al3") + "/" + file.sha256,
                  )
                }
              >
                See what was not read
              </button>
              <button
                type="button"
                className="agency-button"
                disabled={!!busy}
                onClick={() => void review(file.sha256)}
              >
                <Check size={14} />
                {busy === file.sha256 ? "Saving…" : "Mark reviewed"}
              </button>
            </div>
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

// Go through the files in receipt order. A retry or a newly arrived delivery should
// never silently extend a manager's selection or recheck an existing review.
function NewFiles({
  waiting,
  batches,
  navigate,
  check,
  locked,
}: {
  waiting: FileInfo[];
  batches: Batch[];
  navigate: (path: string) => void;
  check: (hash: string) => Promise<boolean>;
  locked: boolean;
}) {
  const [skip, setSkip] = useState<string[]>([]);
  const [notice, report] = useState("");
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const checked = new Set(batches.map((b) => b.data.sha256));
  const files = waiting.filter((f) => !checked.has(f.sha256));
  const selected = files.filter((f) => !skip.includes(f.sha256));
  async function scan() {
    if (running.current || locked) return;
    running.current = true;
    try {
      for (const [i, file] of selected.entries()) {
        if (!mounted.current) return;
        report(`Checking ${i + 1} of ${selected.length} · ${file.name}`);
        if (!(await check(file.sha256))) {
          report(
            `Stopped at ${file.name}. ${i} of ${selected.length} confirmed. Earlier results are saved.`,
          );
          return;
        }
      }
      report(
        `Checked ${selected.length} ${selected.length === 1 ? "file" : "files"} against the policies.`,
      );
    } finally {
      running.current = false;
    }
  }
  if (!files.length && !notice) return null;
  return (
    <section className="dr-panel" aria-label="New change files">
      {!!files.length && (
        <>
          <div className="dr-between">
            <h2>New change files</h2>
            <button
              type="button"
              className="agency-button primary"
              disabled={locked || !selected.length}
              onClick={() => void scan()}
            >
              Check selected ({selected.length})
            </button>
          </div>
          <p>
            Each selected file is compared with the policies, oldest first. The
            check changes no policy. Keep this page open until it finishes.
          </p>
          {files.map((f) => (
            <div key={f.sha256} className="dr-between">
              <label className="dr-check">
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={!skip.includes(f.sha256)}
                  onChange={(e) =>
                    setSkip(
                      e.target.checked
                        ? skip.filter((id) => id !== f.sha256)
                        : [...skip, f.sha256],
                    )
                  }
                />
                <span>
                  <strong>
                    <bdi>{f.name}</bdi>
                  </strong>
                  <small>
                    Received {dateLabel(f.receivedAt)} · {f.sha256.slice(0, 12)}
                    {!!f.unread && ` · ${f.unread} not read`}
                  </small>
                </span>
              </label>
              <button
                className="agency-button"
                disabled={locked}
                onClick={() => navigate(changePath(f.sha256))}
              >
                Review file
              </button>
            </div>
          ))}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
