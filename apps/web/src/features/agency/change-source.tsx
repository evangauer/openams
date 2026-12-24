"use client";

import { useEffect, useState } from "react";
import type { Al3Preview } from "@openams/contracts/al3-preview";
import {
  changeLimit,
  type ChangeFact,
  type UnreadChange,
} from "@openams/contracts";
import { Download, FileCheck2 } from "lucide-react";
import { downloadOriginal, saveCarrierFile } from "./carrier-files";
import { changePath, entryCsv, pairedTemplate } from "./carrier-change-model";
import { dateLabel, human, money, request } from "./model";
import { LayoutReader } from "./layout-reader";

export const message = (e: unknown) =>
  e instanceof Error ? e.message : "Refresh and try again.";
export function Original({ name, sha256 }: { name: string; sha256: string }) {
  const [error, setError] = useState("");
  return (
    <>
      <button
        className="dr-link"
        type="button"
        onClick={() => {
          setError("");
          void downloadOriginal({ name, sha256 }).catch((e) =>
            setError(message(e)),
          );
        }}
      >
        <Download size={15} />
        Original
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

type Source = (
  | {
      facts: ChangeFact[];
      lines?: number[];
      unread?: UnreadChange[];
      checked?: boolean;
    }
  | Al3Preview
) & { name: string };
function PairedEntry({
  data,
  hash,
  navigate,
}: {
  data: Al3Preview;
  hash: string;
  navigate: (path: string) => void;
}) {
  const [selected, choose] = useState("");
  const [kind, setKind] = useState("");
  // Neither record carries a premium, so the amount is advice only.
  const optional = kind === "cancellation" || kind === "reinstatement";
  // A renewal and new business describe a whole term.
  const term = kind === "renewal" || kind === "new_business";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const supported = data.rows.filter((r) => r.number);
  const row = selected ? data.rows[Number(selected)] : undefined;
  async function upload(form: FormData) {
    if (!row || busy) return;
    setError("");
    setBusy(true);
    try {
      const csv = entryCsv(hash, row, form);
      const result = await request<{ sha256: string }>("carrier-files", {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "x-file-name": `Staff-${hash.slice(0, 10)}-M${row.message}-T${row.transaction}.changes.csv`,
        },
        body: new Blob([csv], { type: "application/octet-stream" }),
      });
      navigate(changePath(result.sha256));
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <>
      <LayoutReader hash={hash} navigate={navigate} />
      <h2>Enter a change by hand</h2>
      <p>
        Without a layout, OpenAMS supplies only the transaction position and
        number. Enter the other fields from the original or prepare a change
        file for the whole batch. Verify the insured separately.
      </p>
      <div className="dr-between">
        <span>
          {supported.length} of {data.rows.length} transactions have supported
          numbers
        </span>
        {!!supported.length && supported.length <= changeLimit && (
          <button
            className="agency-button"
            onClick={() =>
              saveCarrierFile(
                new Blob([pairedTemplate(hash, data.rows)], {
                  type: "text/csv",
                }),
                "paired.changes.csv",
              )
            }
          >
            Download paired template
          </button>
        )}
      </div>
      {supported.length > changeLimit && (
        <p>
          Use individual entries or split the export into files of {changeLimit}{" "}
          rows or fewer.
        </p>
      )}
      {supported.length > 0 && (
        <label className="agency-field">
          <span>Original transaction</span>
          <select
            disabled={busy}
            value={selected}
            onChange={(e) => {
              choose(e.target.value);
              setKind("");
              setError("");
            }}
          >
            <option value="">Choose a transaction</option>
            {data.rows.map((item, i) => (
              <option disabled={!item.number} key={i} value={i}>
                M{item.message} · T{item.transaction} ·{" "}
                {item.number || item.issue}
              </option>
            ))}
          </select>
        </label>
      )}
      {row && (
        <form
          className="dr-decision"
          key={selected}
          onSubmit={(e) => {
            e.preventDefault();
            void upload(new FormData(e.currentTarget));
          }}
        >
          <fieldset className="dr-selects" disabled={busy}>
            <label className="agency-field">
              <span>Transaction type</span>
              <select
                name="kind"
                required
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                <option value="">Choose type</option>
                <option value="endorsement">Endorsement</option>
                <option value="cancellation">Cancellation</option>
                <option value="reinstatement">Reinstatement</option>
                <option value="new_business">New business</option>
                <option value="renewal">Renewal</option>
              </select>
            </label>
            <label className="agency-field">
              <span>
                {term ? "Term starts" : "Effective date"}
              </span>
              <input required type="date" name="date" />
            </label>
            {term && (
              <label className="agency-field">
                <span>Term ends</span>
                <input required type="date" name="end" />
              </label>
            )}
            {["carrier", "line", "reference"].map((name) => (
              <label key={name} className="agency-field">
                <span>
                  {name === "reference" ? "Carrier reference" : human(name)}
                </span>
                <input name={name} required maxLength={150} />
              </label>
            ))}
            {term ? (
              <>
                <label className="agency-field">
                  <span>Term premium ($)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    name="premium"
                    required
                    placeholder="Full premium for the term"
                  />
                </label>
                {kind === "renewal" && (
                  <label className="agency-field">
                    <span>Expiring policy number · Only if it changed</span>
                    <input name="prior" maxLength={150} />
                  </label>
                )}
              </>
            ) : (
              <label className="agency-field">
                <span>
                  Premium change ($)
                  {optional ? " · Optional" : ""}
                </span>
                <input
                  key={kind}
                  type="number"
                  step="0.01"
                  name="amount"
                  required={!optional}
                  placeholder="Use a minus sign for a credit"
                />
              </label>
            )}
          </fieldset>
          <label className="dr-check">
            <input type="checkbox" required disabled={busy} />I checked the
            insured, transaction and figures. Save a separate staff entry in the
            carrier inbox for reconciliation.
          </label>
          <div>
            <button className="agency-button primary" disabled={busy}>
              {busy ? "Saving…" : "Save change file"}
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function ChangeSource({
  hash,
  al3,
  refresh,
  navigate,
  run,
  locked,
}: {
  hash: string;
  al3: boolean;
  refresh: () => Promise<void>;
  navigate: (path: string) => void;
  run: () => void;
  locked: boolean;
}) {
  const [data, setData] = useState<Source>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<Source>(`carrier-files/${hash}/${al3 ? "preview" : "changes"}`, {
      signal: abort.signal,
    })
      .then((next) => {
        if (abort.signal.aborted) return;
        // A check on arrival can also have changed the policies in the book.
        if ("facts" in next && next.checked) return refresh();
        setData(next);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(message(e));
      });
    return () => abort.abort();
  }, [al3, hash, attempt, refresh]);
  if (error)
    return (
      <div role="alert">
        {error}{" "}
        <button
          className="dr-link"
          onClick={() => {
            setError("");
            retry((n) => n + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!data) return <p role="status">Checking the original…</p>;
  return (
    <section className="dr-panel">
      <div className="dr-between">
        <div>
          <h2>
            <FileCheck2 size={18} />
            <bdi>{data.name}</bdi>
          </h2>
          <p title={hash}>SHA-256 · {hash.slice(0, 12)}</p>
        </div>
        <Original name={data.name} sha256={hash} />
      </div>
      {"facts" in data ? (
        <>
          <div className="dr-between">
            <strong>
              {data.facts.length}{" "}
              {data.facts.length === 1 ? "change" : "changes"} ready to check
            </strong>
            <button
              disabled={locked}
              className="agency-button primary"
              onClick={run}
            >
              Check against the policies
            </button>
          </div>
          <p>
            OpenAMS will save matches and flag exceptions against the policies.
            The check changes nothing. A change that is not on its policy yet
            can be recorded after you review it.
          </p>
          {!!data.unread?.length && (
            <div className="dr-alert">
              <strong>
                {data.unread.length} not read. The others can be checked without{" "}
                {data.unread.length === 1 ? "it" : "them"}.
              </strong>
              {data.unread.map(({ line, number, problem }) => (
                <div key={line}>
                  Row {line} · {number && <bdi>{number}</bdi>} {problem}
                </div>
              ))}
            </div>
          )}
          {data.facts[0].source && (
            <p className="dr-alert">
              Paired with AL3 · {data.facts[0].source.sha256.slice(0, 12)}. The
              original confirms numbers and positions only. Remaining values
              come from the change file.
            </p>
          )}
          {data.facts.map((fact, i) => (
            <div className="cc-preview" key={i}>
              <strong>{fact.number}</strong>
              <span>
                {human(fact.kind)}
                <small>{fact.reference}</small>
              </span>
              <span>
                {fact.carrier}
                <small>{fact.line}</small>
              </span>
              <span>
                {dateLabel(fact.effectiveDate)}
                <small>
                  {fact.premium !== undefined
                    ? money(fact.premium) + " term premium"
                    : fact.delta !== null
                      ? money(fact.delta)
                      : "No amount"}
                </small>
              </span>
            </div>
          ))}
        </>
      ) : (
        <PairedEntry hash={hash} data={data} navigate={navigate} />
      )}
    </section>
  );
}
