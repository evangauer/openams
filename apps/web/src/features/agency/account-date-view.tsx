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
  useEffect(() => {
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
        const { query, status, ...dates } = parsed.data;
        change(dates);
        setQuery(query);
        setStatus(status);
        notify("Opening view applied");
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
  const controls = enabled && (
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
            localStorage.setItem(
              key,
              JSON.stringify({ ...view, query: query.trim(), status }),
            );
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
        onClick={() => {
          change(initialDates);
          setQuery("");
          setStatus("all");
          try {
            localStorage.removeItem(key);
            notify("Opening view cleared");
          } catch {
            notify("Could not clear saved view");
          }
        }}
      >
        Reset view
      </button>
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
  );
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
    controls,
    query,
    status,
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
