"use client";

import { useMemo, useState } from "react";
import { ChevronRight, Plus, Search } from "lucide-react";
import { CARRIER_TYPES, type CarrierType } from "@openams/contracts";
import { backOr } from "@/components/ui/back";
import {
  money,
  readArchived,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import type { EditIntent } from "./editor";
import { useAgencyDay } from "./exception-day";
import { CarrierEditor } from "./carrier-editor";
import {
  commissionLabel,
  contactLine,
  directory,
  matchesCarrier,
  typeLabel,
  type Carrier,
} from "./carrier-model";
import { useKept } from "./list-filters";
import "./renewal-report.css";
import "./carriers.css";

const limit = 50;
const plural: Record<CarrierType, string> = {
  carrier: "Carriers",
  wholesaler: "Wholesalers",
  mga: "MGAs and programs",
};
const count = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;

export function Carriers({
  book,
  session,
  saved,
  route,
  navigate,
  edit,
}: {
  book: Book;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  /** An entry's id, to open it. */
  route?: string;
  navigate: (path: string) => void;
  /** Opens the workspace's reason form, used here to restore an entry. */
  edit: (intent: EditIntent) => void;
}) {
  const day = useAgencyDay(session.timeZone);
  const { rows, unlisted } = useMemo(() => directory(book, day), [book, day]);
  const writable = session.writableKinds.includes("carriers");
  const manager = ["admin", "manager"].includes(session.actor.role);
  const [type, setType] = useKept<CarrierType | "">("type", "");
  const [query, setQuery] = useKept("query", "");
  const [size, setSize] = useKept("size", limit);
  const [adding, setAdding] = useState<string | null>(null);
  const [archived, setArchived] = useState<Carrier[] | null>(null);
  const [archiveState, setArchiveState] = useState("");
  const opened = rows.find((r) => r.record.id === route);
  const shown = rows.filter(
    (r) => (!type || r.record.data.type === type) && matchesCarrier(r, query),
  );
  async function loadArchived() {
    setArchiveState("Loading…");
    try {
      setArchived(
        (await readArchived(
          "carriers",
          new AbortController().signal,
        )) as Carrier[],
      );
      setArchiveState("");
    } catch (e) {
      setArchiveState(
        e instanceof Error ? e.message : "The archive could not be read.",
      );
    }
  }
  // An entry restored since the archive was read is back in the book.
  const stillArchived = archived?.filter(
    (entry) => !rows.some((r) => r.record.id === entry.id),
  );
  return (
    <section className="rr cd" aria-label="Carriers and markets">
      <header className="agency-page-header">
        <div>
          <h1>Carriers and markets</h1>
          <p>
            Who the agency places business with, where submissions go and who
            to call.
          </p>
        </div>
        {writable && (
          <button
            type="button"
            className="agency-button primary"
            onClick={() => setAdding("")}
          >
            <Plus size={15} />
            Add carrier or market
          </button>
        )}
      </header>
      <section className="rr-box rr-cases">
        <div className="rr-tools cd-tools">
          <div className="portal-tabs" role="group" aria-label="Type">
            {(["", ...Object.keys(CARRIER_TYPES)] as (CarrierType | "")[]).map(
              (key) => (
                <button
                  type="button"
                  key={key || "all"}
                  aria-pressed={type === key}
                  onClick={() => {
                    setType(key);
                    setSize(limit);
                  }}
                >
                  {key ? plural[key] : "All"}{" "}
                  <span>
                    {key
                      ? rows.filter((r) => r.record.data.type === key).length
                      : rows.length}
                  </span>
                </button>
              ),
            )}
          </div>
          <label className="agency-search">
            <Search size={17} />
            <input
              type="search"
              aria-label="Search carriers and markets"
              placeholder="Search name, line or contact"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSize(limit);
              }}
            />
          </label>
        </div>
        <div className="rr-line rr-head cd-line">
          <span>Name</span>
          <span>Submissions and contact</span>
          <span>Lines and commission</span>
          <span>On your books</span>
        </div>
        {shown.slice(0, size).map((r) => {
          const d = r.record.data;
          const [first] = d.contacts;
          const commission = commissionLabel(d);
          return (
            <button
              key={r.record.id}
              type="button"
              className="rr-line cd-line"
              onClick={() => navigate(`carriers/${r.record.id}`)}
            >
              <span>
                <strong>{d.name}</strong>
                <small>
                  {typeLabel(d.type)}
                  {d.aliases.length > 0 &&
                    ` · also ${d.aliases.slice(0, 2).join(", ")}${d.aliases.length > 2 ? ` and ${d.aliases.length - 2} more` : ""}`}
                </small>
              </span>
              <span>
                {d.submissionEmail ||
                  (d.portalUrl && "Portal") ||
                  "No submission address"}
                <small>
                  {first
                    ? contactLine(first)
                    : "No contact recorded"}
                  {d.contacts.length > 1 && ` · +${d.contacts.length - 1}`}
                </small>
              </span>
              <span>
                {d.lines.length
                  ? `${d.lines.slice(0, 3).join(", ")}${d.lines.length > 3 ? ` +${d.lines.length - 3}` : ""}`
                  : "Lines not recorded"}
                <small>{commission || "Commission not recorded"}</small>
              </span>
              <span>
                {r.activeTerms
                  ? `${count(r.activeTerms, "active term")}`
                  : "No active terms"}
                <small>
                  {r.activeTerms ? `${money(r.premiumCents)} · ` : ""}
                  {count(r.openMarkets, "open submission")}
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
          );
        })}
        {!shown.length && (
          <p>
            {rows.length
              ? "No entries match."
              : unlisted.length
                ? "The directory is empty. Start with the names already on your policies and submissions, listed below."
                : "The directory is empty. Add the carriers, wholesalers and MGAs the agency places business with."}
          </p>
        )}
        {shown.length > size && (
          <button
            className="agency-button"
            onClick={() => setSize(size + limit)}
          >
            Show more
          </button>
        )}
      </section>
      {unlisted.length > 0 && (
        <section className="rr-box rr-cases">
          <div className="rr-tools">
            <h2>On your records, not in the directory ({unlisted.length})</h2>
          </div>
          <p>
            Carrier names on active terms, submissions and planned markets that no
            entry answers to. Add an entry, or open an existing one and list the
            name under its other names. No policy is changed either way.
          </p>
          {unlisted.slice(0, 25).map((u) => (
            <div key={u.key} className="rr-line cd-unlisted">
              <span>
                <strong>{u.name}</strong>
              </span>
              <span>
                {count(u.activeTerms, "active term")}
                <small>
                  {u.activeTerms ? `${money(u.premiumCents)} · ` : ""}
                  {u.activeTerms || u.openMarkets
                    ? count(u.openMarkets, "open submission")
                    : "Planned market"}
                </small>
              </span>
              {writable && (
                <button
                  type="button"
                  className="agency-button"
                  onClick={() => setAdding(u.name)}
                >
                  Add to directory
                </button>
              )}
            </div>
          ))}
          {unlisted.length > 25 && (
            <p>
              {unlisted.length - 25} more names appear on fewer records. They
              are listed here as the ones above are added.
            </p>
          )}
        </section>
      )}
      {manager && (
        <details className="rr-box rr-gaps">
          <summary
            onClick={() => {
              if (!archived && !archiveState) void loadArchived();
            }}
          >
            Archived entries
          </summary>
          {archiveState && <p role="status">{archiveState}</p>}
          {stillArchived && !stillArchived.length && (
            <p>No archived entries.</p>
          )}
          {stillArchived?.map((entry) => (
            <div key={entry.id} className="rr-line cd-unlisted">
              <span>
                <strong>{entry.data.name}</strong>
                <small>{typeLabel(entry.data.type)}</small>
              </span>
              <span />
              <button
                type="button"
                className="agency-button"
                onClick={() =>
                  edit({ kind: "carriers", record: entry, action: "restore" })
                }
              >
                Restore
              </button>
            </div>
          ))}
        </details>
      )}
      {route && !opened && (
        <p role="alert">
          That entry is unavailable. It may have been archived.{" "}
          <button type="button" onClick={() => navigate("carriers")}>
            Return to the directory
          </button>
        </p>
      )}
      {opened && (
        <CarrierEditor
          key={opened.record.id}
          row={opened}
          session={session}
          saved={saved}
          close={() => backOr("#carriers")}
        />
      )}
      {adding !== null && (
        <CarrierEditor
          key={"new:" + adding}
          name={adding}
          session={session}
          saved={saved}
          close={() => setAdding(null)}
        />
      )}
    </section>
  );
}
