"use client";
import { FileText, Mail, NotebookText } from "lucide-react";
import { searchExcerpt, type SearchSegment } from "@openams/contracts";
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
import { fileTextNote, passagePlace, RECOGNIZED, type FileTexts } from "./file-text";
import "./history-results.css";

type Said = AmsRecord<"notes" | "correspondence" | "documents">;
const EXCERPT = 240;

function Marked({ text, search, length }: { text: string; search: string; length?: number }) {
  return <Parts parts={searchExcerpt(text, search, length)} />;
}
export function Parts({ parts }: { parts: SearchSegment[] }) {
  return parts.map((part, index) =>
    part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
  );
}
/** Notes, filed email or documents with the words that matched, newest first. */
export function HistoryResults({
  records,
  count,
  search,
  texts,
  book,
  session,
  open,
}: {
  records: Said[];
  count: string;
  search: string;
  texts?: FileTexts;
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
            const file =
              record.kind === "documents" ? (record as AmsRecord<"documents">) : null;
            const note = email || file ? null : (record as AmsRecord<"notes">);
            const inside = file ? texts?.[file.id] : undefined;
            // Copied people are shown only when they are why it matched.
            const copied =
              email?.data.cc &&
              searchExcerpt(email.data.cc, search).some((part) => part.hit);
            return (
              <li key={record.id}>
                <span className="history-results-icon" aria-hidden>
                  {email ? (
                    <Mail size={17} />
                  ) : file ? (
                    <FileText size={17} />
                  ) : (
                    <NotebookText size={17} />
                  )}
                </span>
                <div>
                  <button className="history-results-title" onClick={() => open(record)}>
                    <Marked
                      text={
                        email
                          ? email.data.subject
                          : file
                            ? file.data.name
                            : human(note!.data.category)
                      }
                      search={search}
                    />
                  </button>
                  {file ? (
                    <>
                      {inside?.passage && (
                        <p className="history-results-text">
                          <strong>
                            {passagePlace(inside.passage, file.data.mediaType)}:{" "}
                          </strong>
                          <Parts parts={inside.passage.parts} />
                        </p>
                      )}
                      {file.data.description && (
                        <p className="history-results-text">
                          <Marked text={file.data.description} search={search} length={EXCERPT} />
                        </p>
                      )}
                      {inside?.passage?.recognized && (
                        <p className="history-results-note">{RECOGNIZED}</p>
                      )}
                      {fileTextNote(inside, file.data.mediaType) && (
                        <p className="history-results-note">{fileTextNote(inside, file.data.mediaType)}</p>
                      )}
                    </>
                  ) : (
                    <p className="history-results-text">
                      <Marked
                        text={
                          (email ?? note!).data.body ||
                          "No readable text. Open it for the original."
                        }
                        search={(email ?? note!).data.body ? search : ""}
                        length={EXCERPT}
                      />
                    </p>
                  )}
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
                          : (note?.data.occurredAt ?? record.createdAt),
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
                      <span>
                        {file ? human(file.data.category) : noteAuthor(note!, session)}
                      </span>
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
