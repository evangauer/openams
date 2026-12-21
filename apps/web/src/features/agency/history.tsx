"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { canonicalAccountId } from "./account-identity-model";
import {
  findAccount,
  HISTORY,
  historyKinds,
  mergeRecords,
  readAll,
  request,
  type AgencySession,
  type AmsKind,
  type AmsRecord,
  type Book,
} from "./model";

/*
 * An agency's notes, email, files and reminders are too many to keep in the browser.
 * An account's own are loaded when a screen needs them and added to the book, so
 * everything that reads one account works from a complete set. A screen that shows an
 * account's history waits for "ready"; it never shows part of it as if it were all.
 */
type State = "ready" | "loading" | "error";
type Store = {
  state: (accountId: string) => State;
  load: (accountId: string, retry?: boolean) => void;
  add: (record: AmsRecord) => void;
};
const Context = createContext<Store | null>(null);

/** Names the account and everything merged into it: a later merge has more to load. */
export function historyKey(book: Book, accountId: string) {
  const id = canonicalAccountId(book, accountId) || accountId;
  const merged = findAccount(book, id)?.data.consolidatedAccountIds || [];
  return [id, ...[...merged].sort()].join(" ");
}
export function withHistory(
  book: Book,
  key: string,
  loaded: readonly (readonly [AmsKind, AmsRecord[]])[],
): Book {
  const next: Book = { ...book };
  for (const [kind, records] of loaded)
    next[kind] = mergeRecords(next, kind, records);
  next[HISTORY] = new Set([...(book[HISTORY] || []), key]);
  return next;
}
export function readAccountHistory(
  session: Pick<AgencySession, "readableKinds">,
  accountId: string,
  signal: AbortSignal,
) {
  return Promise.all(
    historyKinds
      // Market activity is read when someone opens a market (market-activity.tsx).
      .filter(
        (kind) =>
          kind !== "marketactivities" && session.readableKinds.includes(kind),
      )
      .map(
        async (kind) =>
          [kind, await readAll(kind, { accountId }, signal)] as const,
      ),
  );
}

export function HistoryProvider({
  book,
  setBook,
  session,
  children,
}: {
  book: Book;
  setBook: Dispatch<SetStateAction<Book>>;
  session: AgencySession | null;
  children: ReactNode;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const running = useRef(new Set<string>());
  const abort = useRef<AbortController | null>(null);
  const actor = session?.actor;
  // Nothing read for one person or agency may reach the next one's book.
  const identity = actor && `${actor.tenantId}/${actor.userId}/${actor.role}`;
  useEffect(() => {
    const current = running.current;
    return () => {
      abort.current?.abort();
      abort.current = null;
      current.clear();
      setFailed(new Set());
    };
  }, [identity]);
  const readable = session?.readableKinds;
  const state = useCallback(
    (accountId: string): State => {
      const key = historyKey(book, accountId);
      return book[HISTORY]?.has(key)
        ? "ready"
        : failed.has(key)
          ? "error"
          : "loading";
    },
    [book, failed],
  );
  const load = useCallback(
    (accountId: string, retry = false) => {
      const key = historyKey(book, accountId);
      if (
        !readable ||
        running.current.has(key) ||
        book[HISTORY]?.has(key) ||
        (failed.has(key) && !retry)
      )
        return;
      abort.current ??= new AbortController();
      const { signal } = abort.current;
      running.current.add(key);
      setFailed((all) => new Set([...all].filter((item) => item !== key)));
      readAccountHistory(
        { readableKinds: readable },
        canonicalAccountId(book, accountId) || accountId,
        signal,
      )
        .then((loaded) => {
          if (signal.aborted) return;
          running.current.delete(key);
          setBook((current) => withHistory(current, key, loaded));
        })
        .catch(() => {
          if (signal.aborted) return;
          running.current.delete(key);
          setFailed((all) => new Set([...all, key]));
        });
    },
    [book, failed, readable, setBook],
  );
  const add = useCallback(
    (record: AmsRecord) =>
      setBook((current) => ({
        ...current,
        [record.kind]: mergeRecords(current, record.kind, [record]),
      })),
    [setBook],
  );
  const store = useMemo(() => ({ state, load, add }), [state, load, add]);
  return <Context.Provider value={store}>{children}</Context.Provider>;
}

/** Loads one account's history. Without an account there is nothing to wait for. */
export function useAccountHistory(accountId: string | null | undefined) {
  const store = useContext(Context);
  if (!store) throw new Error("Account history needs its provider.");
  const { state, load } = store;
  const now: State = accountId ? state(accountId) : "ready";
  useEffect(() => {
    if (accountId && now === "loading") load(accountId);
  }, [accountId, now, load]);
  return {
    state: now,
    ready: now === "ready",
    retry: () => accountId && load(accountId, true),
  };
}
type History = ReturnType<typeof useAccountHistory>;

export function HistoryStatus({ history }: { history: History }) {
  return history.state === "error" ? (
    <p role="alert" className="agency-history-status">
      This account’s notes, email and files couldn’t be loaded.{" "}
      <button type="button" className="account-text-button" onClick={history.retry}>
        Try again
      </button>
    </p>
  ) : (
    <p role="status" className="agency-history-status">
      Loading this account’s notes, email and files…
    </p>
  );
}
/** Shows its children once the account's whole history is in the book. */
export function AccountHistory({
  accountId,
  children,
}: {
  accountId: string | null | undefined;
  children: ReactNode;
}) {
  const history = useAccountHistory(accountId);
  return history.ready ? children : <HistoryStatus history={history} />;
}

/** One history record by id, from the book or the server. null: it isn't available. */
export function useHistoryRecord<K extends AmsKind>(
  book: Book,
  kind: K,
  id: string | null | undefined,
): AmsRecord<K> | null | undefined {
  const add = useContext(Context)?.add;
  const [missing, setMissing] = useState<string | null>(null);
  const found = id
    ? (book[kind]?.find((record) => record.id === id) as AmsRecord<K> | undefined)
    : undefined;
  const wanted = id && !found && missing !== id ? id : null;
  useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController();
    request<{ record: AmsRecord }>(
      `records/${kind}/${encodeURIComponent(wanted)}`,
      { signal: abort.signal },
    )
      .then(({ record }) => {
        if (abort.signal.aborted) return;
        if (record.archivedAt) setMissing(wanted);
        else add?.(record);
      })
      .catch(() => {
        if (!abort.signal.aborted) setMissing(wanted);
      });
    return () => abort.abort();
  }, [wanted, kind, add]);
  return found ?? (id && missing !== id ? undefined : null);
}

/** Every record of some history kinds, for a check that has to compare them all. */
export async function readWholeHistory(
  book: Book,
  kinds: readonly AmsKind[],
  signal: AbortSignal,
  progress?: (count: number) => void,
): Promise<Book> {
  const next: Book = { ...book };
  let before = 0;
  for (const kind of kinds) {
    const records = await readAll(kind, {}, signal, (n) => progress?.(before + n));
    before += records.length;
    next[kind] = records;
  }
  return next;
}
/** The same, on screen: children get a book with those kinds complete. */
export function WholeHistory({
  book,
  kinds,
  children,
}: {
  book: Book;
  kinds: readonly AmsKind[];
  children: (book: Book) => ReactNode;
}) {
  const wanted = kinds.join(",");
  const [full, setFull] = useState<{ from: Book; wanted: string; book: Book } | null>(null);
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController();
    setFailed(false);
    setCount(0);
    readWholeHistory(book, wanted.split(",") as AmsKind[], abort.signal, (n) => {
      if (!abort.signal.aborted) setCount(n);
    })
      .then((next) => {
        if (!abort.signal.aborted) setFull({ from: book, wanted, book: next });
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [book, wanted, attempt]);
  if (!wanted) return children(book);
  if (full?.from === book && full.wanted === wanted) return children(full.book);
  return failed ? (
    <p role="alert" className="agency-history-status">
      The saved records couldn’t all be read, so nothing has been compared.{" "}
      <button
        type="button"
        className="account-text-button"
        onClick={() => setAttempt((n) => n + 1)}
      >
        Try again
      </button>
    </p>
  ) : (
    <p role="status" className="agency-history-status">
      Reading saved records… {count ? count.toLocaleString("en-US") : ""}
    </p>
  );
}
