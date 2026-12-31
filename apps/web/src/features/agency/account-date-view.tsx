import { useState, useEffect, useMemo } from "react";
import { z } from "zod";
import { useAgencyDay } from "./exception-day";
import {
  initialDates,
  accountTerms,
  parseDateSearch,
  type Term,
  type DateView,
} from "./account-dates";
import type { AgencySession, Book } from "./model";

const savedView = z.object({
  field: z.enum(["expirationDate", "effectiveDate"]),
  sort: z.enum(["default", "asc", "desc"]),
  from: z.union([z.iso.date(), z.literal("")]),
  to: z.union([z.iso.date(), z.literal("")]),
  query: z.string().max(40),
  status: z.string().max(60),
});

export function useAccountDates(
  session: AgencySession | null,
  book: Book,
  active: boolean,
) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const day = useAgencyDay(session?.timeZone);
  const key = session?.readableKinds.includes("policies")
    ? "ams.accountDates.v1." +
      JSON.stringify([session.actor.tenantId, session.actor.userId])
    : "";
  const [view, change] = useState<DateView>(initialDates);
  const [message, notify] = useState("");
  const [opening, remember] = useState<z.infer<typeof savedView> | null>(null);
  function apply({ query, status, ...dates }: z.infer<typeof savedView>) {
    change(dates);
    setQuery(query);
    setStatus(status);
    notify("Opening view applied");
  }
  useEffect(() => {
    remember(null);
    change(initialDates);
    setQuery("");
    setStatus("all");
    if (!key) return;
    notify("");
    try {
      const parsed = savedView.safeParse(
        JSON.parse(localStorage.getItem(key) || "null"),
      );
      if (parsed.success) {
        remember(parsed.data);
        apply(parsed.data);
      }
    } catch {
      notify("Saved views unavailable in this browser");
    }
  }, [key]);
  const enabled = active && Boolean(key);
  const { prefix, hint } = parseDateSearch(enabled ? query : "");
  const terms = useMemo(
    () =>
      enabled ? accountTerms(book, day, view, prefix) : new Map<string, Term>(),
    [enabled, book, day, view, prefix],
  );
  function patch(p: Partial<DateView>) {
    change({ ...view, ...p });
    notify("");
  }
  const invalid = Boolean(view.from && view.to && view.from > view.to);
  const [expanded, expand] = useState(false);
  const dateFilter = Boolean(view.from || view.to || view.sort !== "default" || view.field !== initialDates.field);
  const toggle = enabled && (
    <button type="button" className="agency-button" aria-expanded={expanded}
      aria-controls="account-date-controls" onClick={() => expand(!expanded)}>
      Dates{dateFilter ? " •" : ""} {expanded ? "−" : "+"}
    </button>
  );
  const clear = () => {
    change(initialDates);
    setQuery("");
    setStatus("all");
    notify("Filters cleared");
  };
  const controls = enabled && (
    <>
    {!expanded && (dateFilter || hint || message) && (
      <div className="account-date-summary">
        <span role="status">{[
          dateFilter && (view.field === "effectiveDate" ? "Effective" : "Expiration"),
          view.from && "from " + view.from, view.to && "through " + view.to,
          view.sort === "asc" ? "Earliest first" : view.sort === "desc" ? "Latest first" : "",
          invalid ? "End date must be on or after the start date." : hint || message,
        ].filter(Boolean).join(" · ")}</span>
        {(dateFilter || hint) && <button className="account-text-button" onClick={clear}>Clear filters</button>}
      </div>
    )}
    <div id="account-date-controls" hidden={!expanded}>
    <div className="account-date-view">
      <label>
        Filter and sort by
        <select
          value={view.field}
          onChange={(e) =>
            patch({ field: e.target.value as DateView["field"] })
          }
        >
          <option value="expirationDate">Expiration date</option>
          <option value="effectiveDate">Effective date</option>
        </select>
      </label>
      <label>
        From
        <input
          type="date"
          value={view.from}
          onChange={(e) => patch({ from: e.target.value })}
        />
      </label>
      <label>
        Through
        <input
          type="date"
          min={view.from}
          value={view.to}
          onChange={(e) => patch({ to: e.target.value })}
        />
      </label>
      <label>
        Order
        <select
          value={view.sort}
          onChange={(e) => patch({ sort: e.target.value as DateView["sort"] })}
        >
          <option value="default">Default order</option>
          <option value="asc">Earliest first</option>
          <option value="desc">Latest first</option>
        </select>
      </label>
      <button
        className="agency-button"
        disabled={invalid || Boolean(query.trim() && !prefix)}
        onClick={() => {
          try {
            const next = { ...view, query: query.trim(), status };
            localStorage.setItem(key, JSON.stringify(next));
            remember(next);
            notify("Opening view saved in this browser");
          } catch {
            notify("Could not save in this browser");
          }
        }}
      >
        Save opening view
      </button>
      <button
        className="account-text-button"
        onClick={clear}
      >
        Clear filters
      </button>
      {opening && (
        <>
          <button
            className="account-text-button"
            onClick={() => apply(opening)}
          >
            Return to saved view
          </button>
          <button
            className="account-text-button"
            onClick={() => {
              try {
                localStorage.removeItem(key);
                remember(null);
                notify("Saved view deleted");
              } catch {
                notify("Could not delete saved view");
              }
            }}
          >
            Delete saved view
          </button>
        </>
      )}
      <small role="status">
        {invalid
          ? "End date must be on or after the start date."
          : hint
            ? hint
            : query.trim() && !prefix
              ? "Clear text search to save a date view."
              : message || "Search either date with Jan 2027 or 1/4/27."}
      </small>
    </div>
    </div>
    </>
  );
  /** As the page first opens: the saved view, or everything. */
  function restart() {
    change(initialDates);
    setQuery("");
    setStatus("all");
    notify("");
    if (opening) apply(opening);
  }
  function showArchived() {
    change(initialDates);
    setQuery("");
    setStatus("archived");
    notify("");
  }
  return {
    terms,
    view: enabled ? view : initialDates,
    prefix,
    toggle,
    controls,
    query,
    status,
    restart,
    /** Takes off every filter, when there are any to take off. */
    showAll:
      query.trim() || status !== "all" || dateFilter ? clear : undefined,
    showArchived,
    setQuery: (value: string) => {
      setQuery(value);
      notify("");
    },
    setStatus: (value: string) => {
      setStatus(value);
      notify("");
    },
    hint,
  };
}
