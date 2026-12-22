"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownToLine, Search } from "lucide-react";
import type { AmsPage } from "@openams/contracts";
import { searchedInside, type FileTexts } from "./file-text";
import {
  human,
  readAll,
  recordTitle,
  request,
  titles,
  type AmsKind,
  type AmsRecord,
  type Book,
} from "./model";

import { PortalStatusTabs } from "./themes/portal-parts";

const PAGE = 50;
/** Statuses to offer without reading every record to find out which exist. */
const statuses: Partial<Record<AmsKind, string[]>> = {
  reminders: ["ready", "blocked", "scheduled", "dismissed", "cancelled"],
};
export function historyFilters(search: string, status: string) {
  return {
    order: "recent",
    ...(search ? { search } : {}),
    ...(status === "archived"
      ? { includeArchived: "only" }
      : status !== "all"
        ? { status }
        : {}),
  };
}
/** Follows cursors until there are `wanted` records or no more. */
export async function readSome(
  kind: AmsKind,
  filters: Record<string, string>,
  wanted: number,
  from: string | null,
  signal: AbortSignal,
) {
  const items: AmsRecord[] = [];
  let cursor = from;
  let unordered = false;
  let texts: FileTexts;
  let unsearched: AmsPage<AmsRecord>["unsearched"];
  do {
    const query = new URLSearchParams({
      ...filters,
      limit: String(Math.min(500, wanted - items.length)),
      ...(cursor ? { cursor } : {}),
    });
    const page: AmsPage<AmsRecord> = await request(`records/${kind}?${query}`, {
      signal,
    });
    items.push(...page.items);
    cursor = page.nextCursor;
    unordered ||= Boolean(page.unordered);
    if (page.texts) texts = { ...texts, ...page.texts };
    unsearched ??= page.unsearched;
  } while (cursor && items.length < wanted);
  return { items, cursor, unordered, texts, unsearched };
}

/** The whole agency's notes, email, files or reminders: a page at a time, newest first. */
export function HistoryList({
  kind,
  book,
  status,
  setStatus,
  table,
  exportRecords,
  openAccount,
  text,
  setText,
  children,
}: {
  kind: AmsKind;
  book: Book;
  status: string;
  setStatus: (status: string) => void;
  table: (
    records: AmsRecord[],
    count: string,
    search: string,
    texts: FileTexts,
  ) => ReactNode;
  exportRecords: (records: AmsRecord[]) => void;
  openAccount: (account: AmsRecord) => void;
  /** Kept by the caller, so a search survives leaving the page and coming back. */
  text: string;
  setText: (text: string) => void;
  children?: ReactNode;
}) {
  const [search, setSearch] = useState(text.trim());
  const [page, setPage] = useState<{
    key: string;
    items: AmsRecord[];
    cursor: string | null;
    unordered: boolean;
    texts: FileTexts;
    unsearched: AmsPage<AmsRecord>["unsearched"];
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const active = useRef<AbortController | null>(null);
  const shown = useRef(PAGE);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const key = `${kind}:${status}:${search}`;
  // A save puts the record in the book: read the same number of rows again.
  const saved = book[kind];
  const lastKey = useRef(key);
  useEffect(() => {
    const abort = new AbortController();
    active.current = abort;
    if (lastKey.current !== key) shown.current = PAGE;
    lastKey.current = key;
    setError("");
    setBusy(true);
    readSome(kind, historyFilters(search, status), shown.current, null, abort.signal)
      .then((next) => {
        if (!abort.signal.aborted) setPage({ key, ...next });
      })
      .catch((failure) => {
        if (!abort.signal.aborted)
          setError(
            failure instanceof Error ? failure.message : "This list couldn’t be read.",
          );
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [key, kind, search, status, saved, attempt]);
  const current = page?.key === key ? page : null;
  async function more() {
    const signal = active.current?.signal;
    if (!current?.cursor || !signal) return;
    setBusy(true);
    setError("");
    try {
      const next = await readSome(
        kind,
        historyFilters(search, status),
        PAGE,
        current.cursor,
        signal,
      );
      if (signal.aborted) return;
      const items = [
        ...new Map(
          [...current.items, ...next.items].map((row) => [row.id, row]),
        ).values(),
      ];
      shown.current = items.length;
      setPage({
        ...current,
        items,
        cursor: next.cursor,
        texts: { ...current.texts, ...next.texts },
      });
    } catch (failure) {
      if (!signal.aborted)
        setError(failure instanceof Error ? failure.message : "Couldn’t load more.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  async function exportAll() {
    const signal = active.current?.signal;
    if (!signal) return;
    setExporting(0);
    setError("");
    try {
      const rows = await readAll(
        kind,
        historyFilters(search, status),
        signal,
        setExporting,
      );
      if (!signal.aborted) exportRecords(rows);
    } catch (failure) {
      if (!signal.aborted)
        setError(
          `Nothing was exported. ${failure instanceof Error ? failure.message : ""}`,
        );
    } finally {
      setExporting(null);
    }
  }
  const noun = kind === "correspondence" ? "filed emails" : titles[kind].toLowerCase();
  const counted = (total: number) =>
    `${total} ${total === 1 && noun.endsWith("s") ? noun.slice(0, -1) : noun}`;
  const words = search.toLowerCase();
  const named =
    words.length > 2
      ? (book.accounts || [])
          .filter(
            (account) =>
              !(account as AmsRecord<"accounts">).data.consolidation &&
              recordTitle(account).toLowerCase().includes(words),
          )
          .slice(0, 3)
      : [];
  return (
    <>
      <div className="agency-table-toolbar">
        <PortalStatusTabs
          kind={kind}
          book={book}
          statusOf={() => ""}
          statuses={statuses[kind] || []}
          value={status}
          onChange={setStatus}
        />
        <label className="agency-search">
          <Search size={17} />
          <input
            aria-label={`Search ${noun}`}
            value={text}
            maxLength={200}
            onChange={(event) => setText(event.target.value)}
            placeholder={`Search ${noun}…`}
          />
        </label>
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="all">All active records</option>
          <option value="archived">Archived records</option>
          {(statuses[kind] || []).map((value) => (
            <option key={value} value={value}>
              {human(value)}
            </option>
          ))}
        </select>
        <div className="agency-toolbar-spacer" />
        <button
          className="agency-button quiet"
          disabled={exporting !== null || !current?.items.length}
          onClick={() => void exportAll()}
        >
          <ArrowDownToLine size={15} />
          {exporting === null
            ? "Export all matching"
            : `Reading ${exporting.toLocaleString("en-US")}…`}
        </button>
        {children}
      </div>
      {named.length > 0 && (
        <p className="agency-history-status">
          Accounts with this name:{" "}
          {named.map((account) => (
            <button
              key={account.id}
              className="account-text-button"
              onClick={() => openAccount(account)}
            >
              {recordTitle(account)}
            </button>
          ))}
        </p>
      )}
      {current?.unordered && (
        <p role="status" className="agency-history-status">
          These aren’t in date order. Your agency’s older records still need indexing.
        </p>
      )}
      {kind === "documents" && search && current && (
        <p className="agency-history-status">{searchedInside(current)}</p>
      )}
      {error && (
        <p role="alert" className="agency-history-status">
          {error}{" "}
          <button className="account-text-button" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      {current
        ? table(
            current.items,
            current.cursor
              ? `${current.unordered ? "First" : "Newest"} ${counted(current.items.length)}`
              : counted(current.items.length),
            search,
            current.texts,
          )
        : busy && (
            <p role="status" className="agency-history-status">
              {search ? `Searching ${noun}…` : `Opening ${noun}…`}
            </p>
          )}
      {current?.cursor && (
        <button
          className="agency-button agency-history-more"
          disabled={busy}
          onClick={() => void more()}
        >
          {busy ? "Loading…" : `Show ${PAGE} more`}
        </button>
      )}
    </>
  );
}

const mentionKinds: AmsKind[] = ["notes", "correspondence", "documents"];
/** Accounts whose notes, email or files mention the words, from the newest matches. */
export function useMentions(search: string, readable: readonly AmsKind[]) {
  const wanted = search.trim();
  const kinds = mentionKinds.filter((kind) => readable.includes(kind)).join(",");
  const [found, setFound] = useState<{
    search: string;
    ids: Set<string>;
    partial: boolean;
  } | null>(null);
  useEffect(() => {
    if (wanted.length < 3 || !kinds) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      Promise.all(
        kinds
          .split(",")
          .map((kind) =>
            request<AmsPage<AmsRecord>>(
              `records/${kind}?${new URLSearchParams({ ...historyFilters(wanted, "all"), limit: "200" })}`,
              { signal: abort.signal },
            ),
          ),
      )
        .then((pages) => {
          if (abort.signal.aborted) return;
          setFound({
            search: wanted,
            ids: new Set(
              pages.flatMap((page) =>
                page.items.map((row) => (row.data as { accountId: string }).accountId),
              ),
            ),
            partial: pages.some((page) => page.nextCursor),
          });
        })
        // The directory's own matches still stand without these.
        .catch(() => undefined);
    }, 300);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [wanted, kinds]);
  return found?.search === wanted ? found : null;
}
