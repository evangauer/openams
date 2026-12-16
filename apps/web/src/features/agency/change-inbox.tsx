"use client";

import { useEffect, useRef, useState } from "react";
import { dateLabel, request } from "./model";
import { changePath, type Batch } from "./carrier-change-model";
import { message } from "./change-source";

type FileInfo = { name: string; sha256: string; receivedAt: string };
type Receipts = { files: FileInfo[]; next: string | null };

// Scan in receipt order. A retry or a newly arrived delivery should never
// silently extend a manager's selection or recheck an existing review.
export function NewFiles({
  batches,
  navigate,
  check,
  locked,
}: {
  batches: Batch[];
  navigate: (path: string) => void;
  check: (hash: string) => Promise<boolean>;
  locked: boolean;
}) {
  const [page, show] = useState<Receipts>();
  const [error, setError] = useState("");
  const [skip, setSkip] = useState<string[]>([]);
  const [notice, report] = useState("");
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const abort = new AbortController();
    request<Receipts>("carrier-files", { signal: abort.signal })
      .then((result) => {
        if (!abort.signal.aborted) show(result);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(message(e));
      });
    return () => {
      mounted.current = false;
      abort.abort();
    };
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!page) return <p role="status">Checking for new files…</p>;
  const checked = new Set(batches.map((b) => b.data.sha256));
  const files = page.files
    .filter((f) => /\.changes\.csv$/i.test(f.name) && !checked.has(f.sha256))
    .reverse();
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
        `Reconciled ${selected.length} ${selected.length === 1 ? "file" : "files"}. Review exceptions below.`,
      );
    } finally {
      running.current = false;
    }
  }
  if (!files.length && !page.next && !notice) return null;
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
              Reconcile selected ({selected.length})
            </button>
          </div>
          <p>
            Save matches and exceptions for each selected file, oldest first.
            Keep this page open until the checks finish.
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
      {page.next && (
        <p>
          Showing new change files among the latest 50 receipts. Open Carrier
          files for earlier deliveries.
        </p>
      )}
    </section>
  );
}
