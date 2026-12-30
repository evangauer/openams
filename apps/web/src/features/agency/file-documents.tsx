"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import { filedCategories, type FiledCategory } from "@openams/contracts";
import { openDocument } from "./carrier-files";
import {
  findPolicies,
  indexPolicies,
  isChosen,
  placeDocuments,
  policyFor,
  type Choice,
  type Document,
  type Placed,
  type Policy,
  type PolicyIndex,
} from "./document-model";
import { dateLabel, human, request, type AmsRecord, type Book } from "./model";
import { unconfirmed } from "./record-rows";
import { useRowWindow } from "./row-window";

type Answer = {
  filed: { sha256: string; policyId: string; documentId: string }[];
  records: AmsRecord[];
  failed: { sha256: string; message: string }[];
  more: string[];
};
const AT_ONCE = 50;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;
const said = (e: unknown) => (e instanceof Error ? e.message : "Try again.");
const post = (body: object) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const term = ({ data }: Policy) =>
  `${data.line} · ${dateLabel(data.effectiveDate)} to ${dateLabel(data.expirationDate)}`;

function intro(placed: Placed[]) {
  const sure = placed.filter(({ match }) => match.sure).length;
  if (!sure) return "Choose the policy each document belongs to.";
  const names =
    sure === placed.length
      ? sure === 1
        ? "It names"
        : "Each names"
      : `${sure} of them ${sure === 1 ? "names" : "name"}`;
  return `${names} one of your policies and the dates of its term. Look through the list, then file what is ticked together.${sure < placed.length ? " Choose a policy for the others." : ""}`;
}

function PolicyChoice({
  index,
  suggested,
  choose,
  off,
  file,
}: {
  index: PolicyIndex;
  suggested: Policy[];
  choose: (policy: Policy) => void;
  off: boolean;
  file: string;
}) {
  const [search, setSearch] = useState("");
  const names = useMemo(
    () => new Map(index.map(({ policy, client }) => [policy.id, client])),
    [index],
  );
  const found = search.trim()
    ? findPolicies(index, search)
    : suggested.slice(0, 5).map((policy) => ({
        policy,
        client: names.get(policy.id) ?? "",
      }));
  return (
    <div className="fd-choice">
      <label className="agency-search">
        <Search size={17} />
        <input
          type="search"
          value={search}
          disabled={off}
          placeholder="Client or policy number"
          aria-label={`Find the policy for ${file}`}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      {!!found.length && (
        <ul aria-label={search.trim() ? "Policies found" : "Possible policies"}>
          {found.map(({ policy, client }) => (
            <li key={policy.id}>
              <button
                type="button"
                className="fd-policy"
                disabled={off}
                onClick={() => choose(policy)}
              >
                <strong>
                  <bdi>{client}</bdi> · <bdi>{policy.data.number}</bdi>
                </strong>
                <small>{term(policy)}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!!search.trim() && !found.length && <small>No policy found.</small>}
    </div>
  );
}

function DocumentRow({
  placed,
  choice,
  policy,
  client,
  index,
  change,
  skip,
  off,
  failure,
}: {
  placed: Placed;
  choice: Choice | undefined;
  policy: Policy | undefined;
  client: string;
  index: PolicyIndex;
  change: (next: Choice) => void;
  skip?: () => void;
  off: boolean;
  failure?: string;
}) {
  const { file, match, category } = placed;
  const [finding, find] = useState(false);
  const [error, setError] = useState("");
  const label = useId();
  return (
    <li>
      <div className="fd-file">
        <label className="dr-check">
          <input
            type="checkbox"
            aria-label={`File ${file.name}`}
            disabled={off || !policy}
            checked={isChosen(placed, choice)}
            onChange={(e) => change({ ...choice, on: e.target.checked })}
          />
          <span>
            <strong id={label}>
              <bdi>{file.name}</bdi>
            </strong>
            <small>Received {dateLabel(file.receivedAt)}</small>
          </span>
        </label>
        <button
          type="button"
          className="dr-link"
          aria-label={`Open ${file.name}`}
          onClick={() => {
            setError("");
            openDocument(file).catch((e) => setError(said(e)));
          }}
        >
          <ExternalLink size={14} /> Open
        </button>
      </div>
      <div className="fd-place">
        {policy && !finding ? (
          <div>
            <strong>
              <bdi>{client}</bdi> · <bdi>{policy.data.number}</bdi>
            </strong>
            <small>{term(policy)}</small>
            <small>
              {choice?.policyId ? "You chose this policy." : match.why}{" "}
              <button
                type="button"
                className="dr-link"
                disabled={off}
                onClick={() => find(true)}
              >
                Change policy
              </button>
            </small>
          </div>
        ) : (
          <>
            <small>{match.why}</small>
            <PolicyChoice
              index={index}
              suggested={match.terms}
              file={file.name}
              off={off}
              choose={(next) => {
                find(false);
                change({ ...choice, policyId: next.id, on: true });
              }}
            />
          </>
        )}
      </div>
      <div className="fd-kind">
        <select
          aria-label={`Category of ${file.name}`}
          disabled={off}
          value={choice?.category ?? category}
          onChange={(e) =>
            change({ ...choice, category: e.target.value as FiledCategory })
          }
        >
          {filedCategories.map((value) => (
            <option key={value} value={value}>
              {human(value)}
            </option>
          ))}
        </select>
        {skip && (
          <button type="button" className="dr-link" disabled={off} onClick={skip}>
            Not for a policy
          </button>
        )}
      </div>
      {(failure || error) && <p role="alert">{failure || error}</p>}
    </li>
  );
}

/**
 * Carrier documents that wait for a person to file them. One that names its policy and
 * the dates of its term is ticked already. The rest need a policy first.
 */
export function FileDocuments({
  files,
  book,
  saved,
  done,
  single = false,
}: {
  files: Document[];
  book: Book;
  saved: (records: AmsRecord[]) => void;
  /** These need nothing more. */
  done: (sha256s: string[]) => void;
  /** One document someone asked for, whether or not it was filed before. */
  single?: boolean;
}) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [failed, setFailed] = useState<Record<string, string>>({});
  const placed = useMemo(() => placeDocuments(files, book), [files, book]);
  const index = useMemo(
    () => (files.length ? indexPolicies(book) : []),
    [files.length, book],
  );
  const policies = useMemo(
    () => new Map(index.map((entry) => [entry.policy.id, entry])),
    [index],
  );
  const { shown, more } = useRowWindow(placed);
  const chosen = placed.filter((item) => isChosen(item, choices[item.file.sha256]));
  const off = !!progress;
  if (!placed.length && !notice) return null;

  async function file() {
    if (off || !chosen.length) return;
    let left = chosen.map((item) => {
      const choice = choices[item.file.sha256];
      return {
        sha256: item.file.sha256,
        policyId: policyFor(item, choice)!,
        category: choice?.category ?? item.category,
      };
    });
    const total = left.length;
    const filed: string[] = [];
    const problems: Record<string, string> = {};
    setNotice("");
    setError("");
    setFailed({});
    try {
      while (left.length) {
        setProgress(`Filing ${filed.length + 1} of ${total}…`);
        const batch = left.slice(0, AT_ONCE);
        const send = () => request<Answer>("carrier-files/file", post({ files: batch }));
        // Asking twice never files a document twice.
        const answer = await send().catch((e: unknown) => {
          if (!unconfirmed(e)) throw e;
          return send();
        });
        saved(answer.records);
        filed.push(...answer.filed.map(({ sha256 }) => sha256));
        for (const { sha256, message } of answer.failed) problems[sha256] = message;
        const settled = new Set([...filed, ...Object.keys(problems)]);
        const next = left.filter(({ sha256 }) => !settled.has(sha256));
        if (next.length === left.length) throw new Error("The documents could not be filed. Try again.");
        left = next;
      }
    } catch (e) {
      setError(
        unconfirmed(e)
          ? "The save could not be confirmed. Try again: a document is never filed twice on a policy."
          : said(e),
      );
    } finally {
      setProgress("");
      setFailed(problems);
      setChoices((now) =>
        Object.fromEntries(
          Object.entries(now).filter(([sha256]) => !filed.includes(sha256)),
        ),
      );
      if (filed.length) {
        setNotice(
          `${plural(filed.length, "document")} filed on ${filed.length === 1 ? "its policy" : "their policies"}. Nothing was sent to a client.`,
        );
        done(filed);
      }
    }
  }
  async function skip(sha256: string) {
    setError("");
    setProgress("Saving…");
    try {
      await request(`carrier-files/${sha256}/review`, post({}));
      done([sha256]);
    } catch (e) {
      setError(said(e));
    } finally {
      setProgress("");
    }
  }
  return (
    <section className="dr-panel" aria-label="Documents to file">
      {notice && (
        <div className="cc-result" role="status">
          <strong>{notice}</strong>
        </div>
      )}
      {!!placed.length && (
        <>
          <div className="dr-between">
            <div>
              <h2>
                {!single
                  ? "Documents to file"
                  : files[0]?.filed?.length
                    ? "File it on another policy too"
                    : "File this document"}{" "}
                {!single && <small>{placed.length}</small>}
              </h2>
              <p>
                {single
                  ? "Choose the policy it belongs to."
                  : intro(placed)}{" "}
                A
                filed document stays on the policy and can&apos;t be removed.
              </p>
            </div>
            <button
              type="button"
              className="agency-button primary"
              disabled={off || !chosen.length}
              onClick={() => void file()}
            >
              {chosen.length
                ? `File ${plural(chosen.length, "document")}`
                : "File documents"}
            </button>
          </div>
          <ul className="fd-list">
            {shown.map((item) => {
              const { sha256 } = item.file;
              const id = policyFor(item, choices[sha256]);
              const entry = id ? policies.get(id) : undefined;
              return (
                <DocumentRow
                  key={sha256}
                  placed={item}
                  choice={choices[sha256]}
                  policy={entry?.policy}
                  client={entry?.client ?? ""}
                  index={index}
                  change={(next) =>
                    setChoices((now) => ({ ...now, [sha256]: next }))
                  }
                  skip={single ? undefined : () => void skip(sha256)}
                  off={off}
                  failure={failed[sha256]}
                />
              );
            })}
          </ul>
          {more}
        </>
      )}
      {progress && <p role="status">{progress} Keep this page open.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

/** One document from the inbox, filed before or not. */
export function FileOneDocument({
  hash,
  book,
  saved,
  open,
}: {
  hash: string;
  book: Book;
  saved: (records: AmsRecord[]) => void;
  open: (record: AmsRecord) => void;
}) {
  const [file, show] = useState<Document>();
  const [error, setError] = useState("");
  const [attempt, again] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<Document>(`carrier-files/${hash}/found`, { signal: abort.signal })
      .then((next) => !abort.signal.aborted && show(next))
      .catch((e) => !abort.signal.aborted && setError(said(e)));
    return () => abort.abort();
  }, [hash, attempt]);
  const files = useMemo(() => (file ? [file] : []), [file]);
  if (error) return <p role="alert">{error}</p>;
  if (!file) return <p role="status">Reading the document…</p>;
  const places = (file.filed ?? []).flatMap(
    ({ policyId }) => (book.policies ?? []).find(({ id }) => id === policyId) ?? [],
  ) as Policy[];
  return (
    <>
      {!!places.length && (
        <section className="dr-panel" aria-label="Filed on">
          <h2>Filed on</h2>
          <ul className="fd-list">
            {places.map((policy) => (
              <li key={policy.id}>
                <button
                  type="button"
                  className="dr-link"
                  onClick={() => open(policy)}
                >
                  <bdi>{policy.data.number}</bdi>
                </button>
                <span>{term(policy)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <FileDocuments
        single
        files={files}
        book={book}
        saved={saved}
        done={() => again((n) => n + 1)}
      />
    </>
  );
}
