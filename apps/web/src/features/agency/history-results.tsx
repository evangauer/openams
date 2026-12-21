"use client";
import { Mail, NotebookText } from "lucide-react";
import { searchExcerpt } from "@openams/contracts";
import { canonicalAccountId } from "./account-identity-model";
import {
  dateLabel,
  findAccount,
  human,
  noteAuthor,
  recordTitle,
  type AgencySession,
  type AmsRecord,
  type Book,
} from "./model";
import "./history-results.css";

type Said = AmsRecord<"notes" | "correspondence">;
const EXCERPT = 240;

function Marked({ text, search, length }: { text: string; search: string; length?: number }) {
  return searchExcerpt(text, search, length).map((part, index) =>
    part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
  );
}
/** Notes or filed email with the words that matched, newest first. */
export function HistoryResults({
  records,
  count,
  search,
  book,
  session,
  open,
}: {
  records: Said[];
  count: string;
  search: string;
  book: Book;
  session: AgencySession;
  open: (record: AmsRecord) => void;
}) {
  return (
    <section className="history-results" aria-label="Results">
      <p className="history-results-count" role="status">
        {count}
      </p>
      {records.length ? (
        <ol>
          {records.map((record) => {
            const account = findAccount(
              book,
              canonicalAccountId(book, record.data.accountId),
            );
            const email =
              record.kind === "correspondence"
                ? (record as AmsRecord<"correspondence">)
                : null;
            const note = email ? null : (record as AmsRecord<"notes">);
            // Copied people are shown only when they are why it matched.
            const copied =
              email?.data.cc &&
              searchExcerpt(email.data.cc, search).some((part) => part.hit);
            return (
              <li key={record.id}>
                <span className="history-results-icon" aria-hidden>
                  {email ? <Mail size={17} /> : <NotebookText size={17} />}
                </span>
                <div>
                  <button className="history-results-title" onClick={() => open(record)}>
                    <Marked
                      text={email ? email.data.subject : human(note!.data.category)}
                      search={search}
                    />
                  </button>
                  <p className="history-results-text">
                    <Marked
                      text={record.data.body || "No readable text. Open it for the original."}
                      search={record.data.body ? search : ""}
                      length={EXCERPT}
                    />
                  </p>
                  <p className="history-results-facts">
                    {account ? (
                      <button className="account-text-button" onClick={() => open(account)}>
                        {recordTitle(account)}
                        {account.archivedAt && " · Archived account"}
                      </button>
                    ) : (
                      <span>Account unavailable</span>
                    )}
                    <time>
                      {dateLabel(
                        email
                          ? email.data.messageAt || email.createdAt
                          : note!.data.occurredAt,
                      )}
                    </time>
                    {email ? (
                      <span>
                        <Marked text={email.data.from || "Sender unknown"} search={search} />
                        {email.data.to && (
                          <>
                            {" "}
                            to <Marked text={email.data.to} search={search} length={120} />
                          </>
                        )}
                        {copied && (
                          <>
                            {" · Copied "}
                            <Marked text={email.data.cc} search={search} length={120} />
                          </>
                        )}
                      </span>
                    ) : (
                      <span>{noteAuthor(note!, session)}</span>
                    )}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="history-results-none">
          {search
            ? "Nothing matches every word. Try fewer words, or the beginning of a word."
            : "Nothing here yet. Notes and filed email are added from an account."}
        </p>
      )}
    </section>
  );
}
