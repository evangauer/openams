"use client";
import {
  useMemo,
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  type RefObject,
} from "react";
import { ArrowLeft, ChevronRight, Search, Plus, Paperclip } from "lucide-react";
import { AmsRenewalSheetSchema } from "@openams/contracts";
import { DOCUMENT_TYPES, useFileTypes } from "../photo-types";
import {
  request as agencyRequest,
  type AgencySession,
  type AmsRecord,
  type Book,
  human,
  dateLabel,
  money,
} from "./model";
import { useAgencyDay } from "./exception-day";
import { EmailComposer } from "./email-composer";
import { AccountHistory } from "./history";
import { dueLabel } from "./exception-model";
import { useAccountCommand } from "./account-command";
import { marketingPath } from "./renewal-model";
import {
  dashboardRows,
  countdown,
  sheetPath,
  stepOptions,
  linkedMarkets,
  tabs,
  type Row,
  type Plan,
} from "./renewal-dashboard-model";
import { RenewalConflict } from "./renewal-conflict";
import { BrokerProgress, BrokerTools } from "./broker-tools";
import { emptyStep, recoveryTarget, sameStep } from "./renewal-steps";
import { renewalDay } from "./sale-model";
import "./renewal-dashboard.css";

// Kept by the workspace so a trip through an account or marketing case
// doesn't reset the queue. Never keep client searches in browser storage.
export function useRenewalList(session: AgencySession | null) {
  const [filter, pick] = useState("All");
  const [query, search] = useState("");
  const [mine, assign] = useState(false);
  const lastRow = useRef<{ path: string; scroll: number } | null>(null);
  useEffect(() => {
    pick("All");
    search("");
    assign(false);
    lastRow.current = null;
  }, [session?.actor.userId, session?.actor.tenantId]);
  return { filter, pick, query, search, mine, assign, lastRow };
}

type Props = {
  listState: ReturnType<typeof useRenewalList>;
  actionId?: string;
  leaveSheet: RefObject<(() => boolean) | null>;
  book: Book;
  session: AgencySession;
  navigate: (path: string) => void;
  open: (r: AmsRecord) => void;
  saved: (r: AmsRecord[], announce?: boolean) => void;
  accountId?: string;
  date?: string;
};
const owner = (session: AgencySession, id: string | null | undefined) =>
  session.members.find((m) => m.id === id)?.name || "Unassigned";
const total = (row: Row) =>
  money(row.policies.reduce((sum, p) => sum + p.data.premiumCents, 0));
const timing = (r: Row) =>
  r.days < 0 ? "late" : r.days <= 60 ? "soon" : "later";
/** The day someone owes work. Once it has passed it turns red and says how late it is,
 * unless the renewal is finished. */
function DueDate({
  date,
  day,
  done,
}: {
  date: string;
  day: string;
  done?: boolean;
}) {
  const late = !done && date < day;
  return (
    <time
      dateTime={date}
      title={dateLabel(date)}
      className={late ? "rd-overdue" : undefined}
    >
      {late ? dueLabel(date, day) : dateLabel(date)}
    </time>
  );
}
function marketSummary(row: Row) {
  const markets = [
    ...linkedMarkets(row),
    ...row.sheets.flatMap((s) => s.data.markets),
  ];
  if (!markets.length)
    return row.days > 60 ? "Opens " + dateLabel(row.opens) : "No markets";
  return [...new Set(markets.map((m) => m.status))]
    .map(
      (status) =>
        markets.filter((m) => m.status === status).length +
        " " +
        human(status).toLowerCase(),
    )
    .join(" · ");
}

export function RenewalDashboard(props: Props) {
  const { session, book, navigate, accountId, date } = props;
  const day = useAgencyDay(session.timeZone);
  const rows = useMemo(() => dashboardRows(book, day), [book, day]);
  const { filter, pick, query, search, mine, assign, lastRow } =
    props.listState;
  useLayoutEffect(() => {
    const last = lastRow.current;
    if (accountId || !last) return;
    lastRow.current = null;
    const link = document.getElementById(last.path);
    if (link) {
      link.focus({ preventScroll: true });
      window.scrollTo({ top: last.scroll, behavior: "instant" });
    }
  }, [accountId, lastRow]);
  function showSheet(row: Row) {
    lastRow.current = { path: sheetPath(row), scroll: window.scrollY };
    const own =
      mine &&
      stepOptions(row).find(
        (o) => !o.step.stepDone && o.step.ownerId === session.actor.userId,
      );
    navigate(sheetPath(row) + (own ? "?step=" + own.id : ""));
  }
  if (accountId) {
    const options = rows.filter((r) => r.account.id === accountId);
    const row = date
      ? options.find((r) => r.date === date)
      : options.find((r) => r.active) || options.at(-1);
    return (
      <div className="rd">
        {row ? (
          <AccountHistory accountId={row.account.id}>
            <Sheet
              key={sheetPath(row) + (props.actionId || "")}
              {...props}
              row={row}
              options={options}
            />
          </AccountHistory>
        ) : (
          <section className="rd-card">
            <button className="rd-link" onClick={() => navigate("renewals")}>
              All renewals
            </button>
            <h2>No expiration found</h2>
            <p>
              Enter a policy or draft with an expiration date on the account to
              open a sheet.
            </p>
            <button
              className="agency-button"
              onClick={() => navigate("accounts/" + accountId)}
            >
              Open account
            </button>
          </section>
        )}
      </div>
    );
  }
  const visible = rows.filter(
    (r) =>
      r.active &&
      (!mine ||
        stepOptions(r).some(
          ({ step }) => !step.stepDone && step.ownerId === session.actor.userId,
        )) &&
      [
        r.account.data.name,
        r.date,
        ...r.policies.flatMap((p) => [
          p.data.carrier,
          p.data.number,
          p.data.line,
        ]),
        ...r.sheets.flatMap((s) => s.data.markets.map((m) => m.carrier)),
      ].some((t) => t.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const list = visible.filter(tabs[filter]);
  return (
    <div className="rd">
      <header className="agency-page-header">
        <div>
          <h1>Renewals</h1>
          <p>
            Open expirations, soonest first. Choose a date to plan the renewal.
          </p>
        </div>
        <details className="rd-views">
          <summary className="agency-button">More views</summary>
          <div className="rd-actions">
            <button
              className="agency-button"
              onClick={() => navigate("renewals?records")}
            >
              Renewal records
            </button>
            <button
              className="agency-button"
              onClick={() => navigate(marketingPath())}
            >
              Renewal marketing
            </button>
          </div>
        </details>
      </header>
      <section className="rd-card">
        <div className="portal-tabs rd-tabs">
          {Object.entries(tabs).map(([name, inTab]) => (
            <button
              key={name}
              aria-pressed={filter === name}
              onClick={() => pick(name)}
            >
              {name} <span>{visible.filter(inTab).length}</span>
            </button>
          ))}
        </div>
        <div className="rd-actions">
          <label className="rd-search">
            <Search size={16} />
            <input
              aria-label="Search expirations"
              type="search"
              placeholder="Account, policy, line or carrier"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={mine}
              onChange={(e) => assign(e.target.checked)}
            />{" "}
            My next steps
          </label>
        </div>
        <div className="rd-scroll">
          <table data-narrow="stack">
            <thead>
              <tr>
                <th>Account</th>
                <th>Renews</th>
                <th>Next step</th>
                <th>Current carrier</th>
                <th>Markets</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => {
                const steps = stepOptions(r)
                  .filter((o) => !o.planOnly)
                  .filter(
                    ({ step }) =>
                      !mine ||
                      (!step.stepDone && step.ownerId === session.actor.userId),
                  );
                return (
                  <tr key={sheetPath(r)} onClick={() => showSheet(r)}>
                    <td data-label="Account">
                      <a
                        href={"#" + sheetPath(r)}
                        id={sheetPath(r)}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)
                            return;
                          e.preventDefault();
                          showSheet(r);
                        }}
                      >
                        {r.account.data.name}
                      </a>
                      {r.prospect && <em>Prospect</em>}
                      <small>
                        {r.policies
                          .map(
                            (p) =>
                              p.data.line +
                              (p.data.status === "draft" ? " (draft)" : ""),
                          )
                          .join(", ")}
                      </small>
                    </td>
                    <td data-label="Renews">
                      {dateLabel(r.date)}
                      <small>
                        <span className={timing(r)}>{countdown(r.days)}</span>
                      </small>
                    </td>
                    <td data-label="Next step">
                      {steps.map(({ id, label, step }) => (
                        <div key={id}>
                          {steps.length > 1 && <strong>{label} · </strong>}
                          {step.stepDone
                            ? "Step complete · plan next action"
                            : step.nextAction ||
                              (r.days < 0
                                ? "Confirm renewal outcome"
                                : "No next step")}
                          {!step.stepDone && (
                            <small>
                              {owner(session, step.ownerId)}
                              {step.dueDate && (
                                <>
                                  {" · "}
                                  <DueDate date={step.dueDate} day={day} />
                                </>
                              )}
                            </small>
                          )}
                        </div>
                      ))}
                      {r.sheets.map((sheet) => (
                        <BrokerProgress
                          key={sheet.id}
                          row={r}
                          plan={sheet.data}
                        />
                      ))}
                    </td>
                    <td data-label="Current carrier">
                      {[...new Set(r.policies.map((p) => p.data.carrier))].join(
                        ", ",
                      ) || "Unavailable"}
                      <small>{r.policies.length ? total(r) : "—"}</small>
                    </td>
                    <td data-label="Markets">{marketSummary(r)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!list.length && (
          <p className="rd-empty">
            No matching expirations. Check your filters or open renewal records
            for completed cases.
          </p>
        )}
      </section>
    </div>
  );
}

function Sheet({
  row,
  options,
  ...props
}: Props & { row: Row; options: Row[] }) {
  const { session, navigate, open, saved, book } = props;
  const { account } = row;
  const optionsForStep = stepOptions(row);
  const [selected, select] = useState(props.actionId);
  const choice =
    optionsForStep.find((o) => o.id === selected) ||
    optionsForStep.find((o) => selected && o.sheet?.id === selected) ||
    optionsForStep[0];
  const { record: linkedCase, sheet } = choice;
  const [version, base] = useState(sheet?.version);
  const [draft, set] = useState<Plan>(
    () =>
      sheet?.data ||
      AmsRenewalSheetSchema.parse({
        accountId: account.id,
        expirationDate: row.date,
      }),
  );
  function switchStep(id: string) {
    const next = optionsForStep.find((o) => o.id === id);
    if (!next || dirty) return;
    select(id);
    base(next.sheet?.version);
    set(
      next.sheet?.data ??
        AmsRenewalSheetSchema.parse({
          accountId: account.id,
          expirationDate: row.date,
        }),
    );
    setEdit(undefined);
    setCaseVersion(undefined);
    report("");
    showRequest("");
  }
  const [edit, setEdit] = useState<
    Pick<Plan, "nextAction" | "stepDone" | "ownerId" | "dueDate"> | undefined
  >();
  const [caseVersion, setCaseVersion] = useState<string>();
  const step = linkedCase ? edit || choice.step : draft;
  const review = linkedCase?.data.premiumReview;
  const protectedStep = Boolean(
    linkedCase &&
      (!session.writableKinds.includes("renewals") ||
        (review && review.status !== "reviewed")),
  );
  const caseOpens = renewalDay(book, row.date);
  const day = useAgencyDay(session.timeZone);
  const late = Boolean(!step.stepDone && step.dueDate && step.dueDate < day);
  const [dirty, change] = useState(false);
  const [noteDirty, noteChange] = useState(false);
  const { leaveSheet } = props;
  useLayoutEffect(() => {
    if (!dirty && !noteDirty) return;
    leaveSheet.current = () => window.confirm("Discard unsaved changes?");
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      leaveSheet.current = null;
      window.removeEventListener("beforeunload", warn);
    };
  }, [dirty, noteDirty, leaveSheet]);
  const [notice, report] = useState("");
  const [request, showRequest] = useState("");
  const [compose, setCompose] = useState(false);
  const documents = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (doc) =>
      !doc.archivedAt &&
      (doc.data.accountId === account.id ||
        account.data.consolidatedAccountIds.includes(doc.data.accountId)),
  );
  const mutation = useAccountCommand((records) => {
    saved(records);
    const updated = records.find(
      (r) => r.kind === "renewalsheets" && (!sheet || sheet.id === r.id),
    ) as AmsRecord<"renewalsheets">;
    if (updated) {
      select(linkedCase?.id || updated.id);
      base(updated.version);
      set(updated.data);
      setEdit(undefined);
      setCaseVersion(undefined);
      change(false);
      report("Sheet saved");
    }
  });
  const writable = session.writableKinds.includes("renewalsheets");
  function patch(values: Partial<Plan>) {
    if (values.items) showRequest("");
    change(true);
    report("");
    set({ ...draft, ...values });
  }
  function patchStep(values: Partial<typeof step>) {
    if (!linkedCase) return patch(values);
    setCaseVersion((prev) => prev ?? linkedCase.version);
    setEdit({ ...step, ...values });
    change(true);
    report("");
  }
  const markets = draft.markets,
    items = draft.items;
  const members = session.members.filter((m) => m.active);
  const pending = items.filter((i) => !i.received && i.from === "client");
  const linked = linkedMarkets(row);
  const save = () =>
    mutation.run(() => ({
      id: crypto.randomUUID(),
      action: sheet ? "update" : "create",
      kind: "renewalsheets",
      ...(sheet ? { recordId: sheet.id, expectedVersion: version } : {}),
      data:
        linkedCase && sheet && sameStep(sheet, linkedCase)
          ? { ...draft, ...emptyStep }
          : draft,
      ...(linkedCase &&
        edit &&
        caseVersion && {
          renewalStep: {
            id: linkedCase.id,
            expectedVersion: caseVersion,
            nextAction: edit.stepDone ? "" : edit.nextAction,
            ownerId: edit.ownerId,
            followUpDate: edit.stepDone ? null : edit.dueDate,
          },
        }),
      reason: "Renewal planning",
    }));
  const go = navigate;
  return (
    <>
      <button className="rd-link" onClick={() => go("renewals")}>
        <ArrowLeft size={15} /> All renewals
      </button>
      <header className="rd-heading">
        <div>
          <h1>{account.data.name}</h1>
          <p>
            {row.prospect ? "Prospect · " : ""}
            {row.policies.map((p) => p.data.line).join(" · ")}
          </p>
          <button
            className="rd-link"
            onClick={() => go("accounts/" + account.id)}
          >
            Open account <ChevronRight size={14} />
          </button>
        </div>
        <div>
          <strong className={timing(row)}>{countdown(row.days)}</strong>
          <select
            aria-label="Renewal date"
            value={row.date}
            onChange={(e) =>
              go(sheetPath(options.find((o) => o.date === e.target.value)!))
            }
          >
            {options.map((o) => (
              <option key={o.date} value={o.date}>
                {dateLabel(o.date)}
                {!o.active ? " · History" : ""}
              </option>
            ))}
          </select>
        </div>
      </header>
      <div className="rd-sheet">
        <form
          className="rd-plan"
          id="renewal-plan"
          onInvalidCapture={(event) => {
            // Unhide every invalid field before native validation moves focus.
            const details =
              event.target instanceof Element &&
              event.target.closest("details");
            if (details) details.open = true;
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="rd-bar">
            <fieldset
              disabled={
                !writable ||
                mutation.busy ||
                mutation.uncertain ||
                mutation.conflict
              }
            >
              {optionsForStep.length > 1 && (
                <label>
                  Action to edit
                  {row.sheets.length > 1 ? (
                    <small>
                      Merged accounts have separate plans for this date. Changes
                      apply to the selected plan.
                    </small>
                  ) : (
                    optionsForStep.some((option) => !option.record) && (
                      <small>
                        This date also has a separate sheet step. Review both
                        before completing one.
                      </small>
                    )
                  )}
                  <select
                    disabled={dirty}
                    value={choice.id}
                    onChange={(e) => switchStep(e.target.value)}
                  >
                    {optionsForStep.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {protectedStep && linkedCase && (
                <button
                  className="rd-link"
                  type="button"
                  onClick={() => go(marketingPath(linkedCase.id))}
                >
                  Manage this handoff in Renewal marketing
                </button>
              )}
              <div className="rd-step">
                {choice.planOnly ? (
                  <p>Choose the renewal case above to change its next step.</p>
                ) : (
                  <>
                    <label>
                      {step.stepDone ? "Completed step" : "Next step"}
                      <input
                        disabled={protectedStep}
                        maxLength={500}
                        required={
                          !linkedCase && Boolean(step.dueDate || step.ownerId)
                        }
                        placeholder="What needs to happen next?"
                        value={step.nextAction}
                        onChange={(e) =>
                          patchStep({
                            nextAction: e.target.value,
                            stepDone: false,
                          })
                        }
                      />
                    </label>
                    <label>
                      Owner
                      <select
                        disabled={protectedStep}
                        value={step.ownerId || ""}
                        onChange={(e) =>
                          patchStep({ ownerId: e.target.value || null })
                        }
                      >
                        <option value="">Unassigned</option>
                        {members.map((m) => (
                          <option value={m.id} key={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Due date
                      {late && <b className="rd-overdue"> · Overdue</b>}
                      <input
                        disabled={protectedStep}
                        type="date"
                        value={step.dueDate || ""}
                        onChange={(e) =>
                          patchStep({ dueDate: e.target.value || null })
                        }
                      />
                    </label>
                    {writable && !protectedStep && step.nextAction && (
                      <button
                        className="agency-button"
                        type="button"
                        onClick={() => patchStep({ stepDone: !step.stepDone })}
                      >
                        {step.stepDone ? "Reopen step" : "Mark done"}
                      </button>
                    )}
                  </>
                )}
                {writable && (
                  <button
                    className="agency-button primary rd-save"
                    disabled={!dirty}
                  >
                    {mutation.busy ? "Saving…" : "Save sheet"}
                  </button>
                )}
              </div>
            </fieldset>
            {dirty && (
              <small>
                {linkedCase && edit?.stepDone
                  ? "Save to clear this step and its due date. The case stays open."
                  : linkedCase && edit
                    ? "Save sheet updates the case and My day."
                    : "Unsaved changes · Save sheet to update the dashboard."}
              </small>
            )}
            {notice && <p role="status">{notice}</p>}
            {mutation.conflict ? (
              <RenewalConflict
                policies={row.policies}
                session={session}
                sheet={sheet}
                renewal={linkedCase}
                draft={draft}
                edit={edit}
                resume={(latest, plan, action) => {
                  const updated: AmsRecord[] = [];
                  if (latest.sheet) updated.push(latest.sheet);
                  if (latest.renewal) updated.push(latest.renewal);
                  saved(updated, false);
                  select(recoveryTarget(latest.renewal, latest.sheet));
                  base(latest.sheet?.version);
                  set(plan);
                  setEdit(action);
                  setCaseVersion(action && latest.renewal?.version);
                  showRequest("");
                  report(
                    "Draft updated. Check your changes and save the sheet.",
                  );
                  mutation.clearConflict();
                }}
              />
            ) : (
              mutation.error && (
                <p role="alert">
                  {mutation.error}{" "}
                  {mutation.uncertain && (
                    <button type="button" onClick={() => void mutation.retry()}>
                      Retry save
                    </button>
                  )}
                </p>
              )
            )}
          </div>
          <section className="rd-card">
            <div className="rd-between">
              <h2>Marketing plan</h2>
              {writable && (
                <button
                  type="button"
                  className="agency-button"
                  disabled={
                    markets.length >= 50 ||
                    mutation.busy ||
                    mutation.uncertain ||
                    mutation.conflict
                  }
                  onClick={() =>
                    patch({
                      markets: [
                        ...markets,
                        {
                          carrier: "",
                          status: "planned",
                          access: "",
                          premiumCents: null,
                          followUp: "",
                          declineReason: "",
                          followUpDate: null,
                        },
                      ],
                    })
                  }
                >
                  <Plus size={14} /> Add market
                </button>
              )}
            </div>
            <p>
              {!row.active
                ? "Historical expiration."
                : row.days > 60
                  ? "Outside the 60-day planning window."
                  : row.days < 0
                    ? "Renewal date passed. Confirm the outcome."
                    : "Within the 60-day window."}{" "}
              Planning starts {dateLabel(row.opens)}.{" "}
              {caseOpens
                ? "The agency opens cases on " + dateLabel(caseOpens) + ". "
                : "Cases open manually. "}
              Entries are internal. Saving does not contact a market.
            </p>
            {row.cases.map((c) => (
              <button
                type="button"
                className="rd-link"
                key={c.record.id}
                onClick={() => go(marketingPath(c.record.id))}
              >
                {c.record.data.title} · {human(c.record.data.stage)}{" "}
                <ChevronRight size={14} />
              </button>
            ))}
            {linked.map((m, i) => (
              <p key={i}>
                <b>{m.carrier}</b> · {human(m.status)} ·{" "}
                {m.premiumCents == null ? "—" : money(m.premiumCents)} · Linked
                opportunity{" "}
                {m.tracking?.followUpOn && dateLabel(m.tracking.followUpOn)}
              </p>
            ))}
            {!markets.length && !linked.length && (
              <p className="rd-empty">No markets recorded yet.</p>
            )}
            <fieldset
              disabled={
                !writable ||
                mutation.busy ||
                mutation.uncertain ||
                mutation.conflict
              }
            >
              {markets.map((m, i) => {
                const edit = (values: Partial<typeof m>) =>
                  patch({
                    markets: markets.map((v, j) =>
                      j === i ? { ...v, ...values } : v,
                    ),
                  });
                return (
                  <details
                    className="rd-market-wrap"
                    key={`${sheet?.id}-${version}-${i}-${markets.length}`}
                    open={i === markets.length - 1}
                  >
                    <summary>
                      {m.carrier || "New market"} · {human(m.status)}
                      {m.followUpDate && m.status !== "declined" && (
                        <>
                          {" · "}
                          <DueDate
                            date={m.followUpDate}
                            day={day}
                            done={!row.active}
                          />
                        </>
                      )}
                    </summary>
                    <div className="rd-market">
                      <label>
                        Market
                        <input
                          required
                          maxLength={160}
                          value={m.carrier}
                          onChange={(e) => edit({ carrier: e.target.value })}
                        />
                      </label>
                      <label>
                        Access through
                        <input
                          maxLength={160}
                          placeholder="Direct or wholesaler"
                          value={m.access}
                          onChange={(e) => edit({ access: e.target.value })}
                        />
                      </label>
                      <label>
                        Status
                        <select
                          value={m.status}
                          onChange={(e) =>
                            edit({ status: e.target.value as typeof m.status })
                          }
                        >
                          {[
                            "planned",
                            "need_access",
                            "submitted",
                            "quoted",
                            "declined",
                          ].map((s) => (
                            <option value={s} key={s}>
                              {human(s)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Premium ($)
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          defaultValue={
                            m.premiumCents === null ? "" : m.premiumCents / 100
                          }
                          onChange={(e) =>
                            edit({
                              premiumCents: e.target.value
                                ? Math.round(Number(e.target.value) * 100)
                                : null,
                            })
                          }
                        />
                      </label>
                      <label>
                        Follow-up
                        <input
                          maxLength={500}
                          value={m.followUp}
                          onChange={(e) => edit({ followUp: e.target.value })}
                        />
                      </label>
                      <label>
                        Follow-up date
                        <input
                          type="date"
                          value={m.followUpDate || ""}
                          onChange={(e) =>
                            edit({ followUpDate: e.target.value || null })
                          }
                        />
                      </label>
                      {m.status === "declined" && (
                        <label>
                          Decline reason
                          <input
                            required
                            maxLength={500}
                            value={m.declineReason}
                            onChange={(e) =>
                              edit({ declineReason: e.target.value })
                            }
                          />
                        </label>
                      )}
                      {writable && (
                        <button
                          className="rd-link"
                          type="button"
                          onClick={() =>
                            patch({
                              markets: markets.filter((_, j) => j !== i),
                            })
                          }
                        >
                          Remove market
                        </button>
                      )}
                    </div>
                  </details>
                );
              })}
            </fieldset>
          </section>
          <aside>
            <section className="rd-card">
              <h2>Needed to quote</h2>
              <p>
                {items.filter((i) => i.received).length} of {items.length}{" "}
                received
              </p>
              <fieldset
                disabled={
                  !writable ||
                  mutation.busy ||
                  mutation.uncertain ||
                  mutation.conflict
                }
              >
                {items.map((item, i) => {
                  const edit = (values: Partial<typeof item>) =>
                    patch({
                      items: items.map((v, j) =>
                        j === i ? { ...v, ...values } : v,
                      ),
                    });
                  return (
                    <div key={i} className="rd-item">
                      <input
                        type="checkbox"
                        aria-label={"Received " + item.title}
                        checked={item.received}
                        onChange={(e) =>
                          edit({
                            received: e.target.checked,
                            documentId: undefined,
                          })
                        }
                      />
                      <input
                        required
                        aria-label="Required item"
                        placeholder="Document"
                        maxLength={200}
                        value={item.title}
                        onChange={(e) => edit({ title: e.target.value })}
                      />
                      <select
                        aria-label="Requested from"
                        value={item.from}
                        onChange={(e) =>
                          edit({ from: e.target.value as typeof item.from })
                        }
                      >
                        {["client", "carrier", "agency"].map((s) => (
                          <option value={s} key={s}>
                            {human(s)}
                          </option>
                        ))}
                      </select>
                      {writable && (
                        <button
                          className="rd-link"
                          aria-label={"Remove " + item.title}
                          type="button"
                          onClick={() =>
                            patch({ items: items.filter((_, j) => j !== i) })
                          }
                        >
                          ×
                        </button>
                      )}
                      {item.received &&
                        session.readableKinds.includes("documents") && (
                          <select
                            style={{ gridColumn: "1 / -1" }}
                            aria-label={"File for " + item.title}
                            value={item.documentId || ""}
                            onChange={(e) =>
                              edit({ documentId: e.target.value || undefined })
                            }
                          >
                            <option value="">
                              Link account file (optional)
                            </option>
                            {item.documentId &&
                              !documents.some(
                                (d) => d.id === item.documentId,
                              ) && (
                                <option value={item.documentId} disabled>
                                  Linked file unavailable
                                </option>
                              )}
                            {documents.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.data.name}
                              </option>
                            ))}
                          </select>
                        )}
                    </div>
                  );
                })}
                {writable && (
                  <button
                    type="button"
                    className="rd-link"
                    disabled={items.length >= 100}
                    onClick={() =>
                      patch({
                        items: [
                          ...items,
                          { title: "", from: "client", received: false },
                        ],
                      })
                    }
                  >
                    + Add item
                  </button>
                )}
              </fieldset>
              {pending.length > 0 && (
                <button
                  className="agency-button"
                  type="button"
                  onClick={() =>
                    showRequest(
                      "Hi,\n\nCould you send the following for the " +
                        dateLabel(row.date) +
                        " renewal?\n\n" +
                        pending.map((i) => "• " + i.title).join("\n") +
                        "\n\nThank you!",
                    )
                  }
                >
                  Draft request to client
                </button>
              )}
              {request && (
                <label>
                  Draft only · review or copy
                  <textarea
                    rows={6}
                    value={request}
                    onChange={(e) => showRequest(e.target.value)}
                  />
                </label>
              )}
              {request && session.outgoingMailEnabled && (
                <button
                  className="agency-button"
                  type="button"
                  onClick={() => setCompose(true)}
                >
                  Review email
                </button>
              )}
            </section>
            <section className="rd-card">
              <h2>Broker of record</h2>
              <fieldset
                disabled={
                  !writable ||
                  mutation.busy ||
                  mutation.uncertain ||
                  mutation.conflict
                }
              >
                <label>
                  Current broker
                  <input
                    maxLength={160}
                    value={draft.broker}
                    onChange={(e) => patch({ broker: e.target.value })}
                  />
                </label>
                <label>
                  Commission split
                  <input
                    maxLength={160}
                    placeholder="Not agreed"
                    value={draft.split}
                    onChange={(e) => patch({ split: e.target.value })}
                  />
                </label>
                <BrokerTools
                  row={row}
                  book={book}
                  session={session}
                  saved={saved}
                  open={open}
                  plan={draft}
                  patch={patch}
                />
              </fieldset>
            </section>
            <section className="rd-card">
              <h2>Expiring premium</h2>
              {row.policies.map((p) => (
                <div key={p.id} className="rd-line">
                  <button
                    type="button"
                    className="rd-link"
                    onClick={() => open(p)}
                  >
                    {p.data.line}
                    {p.data.status === "draft" ? " · Draft" : ""}
                  </button>
                  <b>{money(p.data.premiumCents)}</b>
                  <small>
                    {p.data.carrier} · {p.data.number}
                  </small>
                  {p.data.sourceDocumentId &&
                    book.documents?.find(
                      (d) => d.id === p.data.sourceDocumentId,
                    ) && (
                      <button
                        type="button"
                        className="rd-link"
                        onClick={() =>
                          open(
                            book.documents!.find(
                              (d) => d.id === p.data.sourceDocumentId,
                            )!,
                          )
                        }
                      >
                        Open policy file
                      </button>
                    )}
                </div>
              ))}
              <div className="rd-between">
                <b>Total</b>
                <b>{total(row)}</b>
              </div>
            </section>
          </aside>
        </form>
        {dirty && writable && (
          <div className="rd-mobile-save">
            {mutation.conflict && (
              <button
                className="rd-link"
                type="button"
                onClick={() => document.getElementById("rd-conflict")?.focus()}
              >
                Review changes
              </button>
            )}
            <button
              className="agency-button primary"
              form="renewal-plan"
              disabled={
                mutation.busy || mutation.uncertain || mutation.conflict
              }
            >
              {mutation.busy ? "Saving…" : "Save sheet"}
            </button>
          </div>
        )}
        {compose && (
          <EmailComposer
            account={account}
            session={session}
            book={book}
            saved={saved}
            start={{
              subject: "Items for your " + dateLabel(row.date) + " renewal",
              body: request,
            }}
            close={() => setCompose(false)}
          />
        )}
        <Notes {...props} navigate={go} row={row} noteChange={noteChange} />
      </div>
    </>
  );
}

function Notes({
  row,
  book,
  session,
  open,
  saved,
  navigate,
  noteChange,
}: Props & { row: Row; noteChange: (dirty: boolean) => void }) {
  const [body, write] = useState("");
  const [category, choose] = useState("call");
  const [files, attach] = useState<string[]>([]);
  const [when, date] = useState("");
  const [uploading, upload] = useState(false);
  const [error, fail] = useState("");
  const accept = useFileTypes(DOCUMENT_TYPES);
  useEffect(
    () =>
      noteChange(
        Boolean(
          body || files.length || uploading || when || category !== "call",
        ),
      ),
    [body, files, uploading, when, category, noteChange],
  );
  async function addFile(file: File) {
    upload(true);
    fail("");
    try {
      const query = new URLSearchParams({
        commandId: crypto.randomUUID(),
        category: "correspondence",
      });
      const result = await agencyRequest<{ records: AmsRecord[] }>(
        `accounts/${row.account.id}/documents?${query}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "x-file-name": encodeURIComponent(file.name),
          },
          body: file,
        },
      );
      saved(result.records);
      const doc = result.records.find((r) => r.kind === "documents");
      if (!doc) throw new Error("Check Account files before uploading again.");
      attach((previous) => [...new Set([...previous, doc.id])]);
    } catch (e) {
      fail(
        e instanceof Error
          ? e.message
          : "Check Account files before uploading again.",
      );
    } finally {
      upload(false);
    }
  }
  const ids = new Set([
    row.account.id,
    ...row.account.data.consolidatedAccountIds,
  ]);
  const docs = ((book.documents || []) as AmsRecord<"documents">[]).filter(
    (r) => !r.archivedAt && ids.has(r.data.accountId),
  );
  const notes = ((book.notes || []) as AmsRecord<"notes">[])
    .filter(
      (r) =>
        !r.archivedAt &&
        ids.has(r.data.accountId) &&
        r.data.renewalDate === row.date,
    )
    .sort((a, b) => b.data.occurredAt.localeCompare(a.data.occurredAt));
  const mutation = useAccountCommand((records) => {
    saved(records);
    write("");
    attach([]);
    date("");
    choose("call");
  });
  return (
    <section className="rd-card rd-notes">
      <h2>Call and meeting notes</h2>
      {session.writableKinds.includes("notes") && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void mutation.run(() => ({
              id: crypto.randomUUID(),
              action: "create",
              kind: "notes",
              reason: "",
              data: {
                accountId: row.account.id,
                category,
                body,
                renewalDate: row.date,
                documentIds: files,
                occurredAt: (when ? new Date(when) : new Date()).toISOString(),
              },
            }));
          }}
        >
          <fieldset disabled={mutation.busy || mutation.uncertain || uploading}>
            <div className="rd-actions">
              <select
                aria-label="Note type"
                value={category}
                onChange={(e) => choose(e.target.value)}
              >
                {["call", "meeting", "email", "note"].map((c) => (
                  <option value={c} key={c}>
                    {human(c)}
                  </option>
                ))}
              </select>
              <label>
                When · local time (defaults to now)
                <input
                  type="datetime-local"
                  value={when}
                  onChange={(e) => date(e.target.value)}
                />
              </label>
            </div>
            <textarea
              aria-label="New renewal note"
              rows={3}
              maxLength={20000}
              required
              value={body}
              onChange={(e) => write(e.target.value)}
              placeholder="Who you spoke with, what was decided, and who does what next"
            />
            <div className="rd-actions">
              <button className="agency-button primary" disabled={!body.trim()}>
                Save note
              </button>
              <label>
                <Paperclip size={14} /> Attach account file
                <select
                  value=""
                  disabled={!docs.length || files.length >= 10}
                  onChange={(e) => attach([...files, e.target.value])}
                >
                  <option disabled value="">
                    {docs.length ? "Choose a file" : "No files on account"}
                  </option>
                  {docs
                    .filter((d) => !files.includes(d.id))
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.data.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            {session.writableKinds.includes("documents") && (
              <label>
                Upload to account files now and attach to this note
                <input
                  type="file"
                  accept={accept}
                  disabled={files.length >= 10}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void addFile(file);
                  }}
                />
              </label>
            )}
            {uploading && <p role="status">Uploading…</p>}
            {error && <p role="alert">{error}</p>}
            {files.map((id) => (
              <button
                type="button"
                key={id}
                className="rd-link"
                onClick={() => attach(files.filter((f) => f !== id))}
              >
                {docs.find((d) => d.id === id)?.data.name} ×
              </button>
            ))}
          </fieldset>
        </form>
      )}
      {mutation.error && (
        <p role="alert">
          {mutation.error}{" "}
          {mutation.uncertain && (
            <button onClick={() => void mutation.retry()}>Retry note</button>
          )}
        </p>
      )}
      {notes.map((n) => (
        <article key={n.id}>
          <small>
            {human(n.data.category)} ·{" "}
            {new Date(n.data.occurredAt).toLocaleString()} ·{" "}
            {owner(session, n.createdBy)}
          </small>
          <p>{n.data.body}</p>
          {n.data.documentIds?.map((id) => {
            const d = docs.find((d) => d.id === id);
            return d ? (
              <button className="rd-link" key={id} onClick={() => open(d)}>
                <Paperclip size={14} />
                {d.data.name}
              </button>
            ) : (
              <small key={id}>File unavailable</small>
            );
          })}
        </article>
      ))}
    </section>
  );
}
