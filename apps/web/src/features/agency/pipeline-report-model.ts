import {
  AMS_LOSS_REASONS,
  hitRatio,
  pipelineReport,
  type PipelineExpiring,
  type PipelineGroup,
  type PipelineOutcome,
  type PipelineReport,
} from "@openams/contracts";
import type { AgencySession, AmsRecord, Book } from "./model";

export type Focus = {
  by: "producer" | "source" | "line" | "reason";
  key: string;
  label: string;
};
type Account = AmsRecord<"accounts">;

const fold = (text: string) => text.trim().toLocaleLowerCase();
export const percent = (ratio: number | null) =>
  ratio === null ? "—" : `${Math.round(ratio * 100)}%`;
export const groupRatio = (g: PipelineGroup) => percent(hitRatio(g.won, g.lost));
export const monthLabel = (month: string) =>
  new Date(`${month}-15T12:00:00`).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
export const basisLabel: Record<PipelineExpiring["basis"], string> = {
  confirmed: "Confirmed",
  recorded: "From the opportunity",
  estimated: "Estimated",
};
export const reasonLabel = (o: { lossReason: PipelineOutcome["lossReason"] }) =>
  o.lossReason ? AMS_LOSS_REASONS[o.lossReason] : "No reason chosen";

/** The report for the records loaded in this tab, with names to show. */
export function pipelineView(
  book: Book,
  session: AgencySession,
  today: string,
  range: { from: string; to: string },
  producerId: string,
) {
  const report = pipelineReport({
    opportunities: (book.opportunities ?? []) as AmsRecord<"opportunities">[],
    policies: (book.policies ?? []) as AmsRecord<"policies">[],
    carriers: (book.carriers ?? []) as AmsRecord<"carriers">[],
    timeZone: session.timeZone || "UTC",
    today,
    ...range,
    producerId: producerId || undefined,
  });
  const accounts = new Map(
    ([...(book.accounts ?? []), ...(book.archivedAccounts ?? [])] as Account[]).map(
      (a) => [a.id, a],
    ),
  );
  const members = new Map(session.members.map((m) => [m.id, m.name]));
  const account = (id: string) => {
    const saved = accounts.get(id);
    return (
      accounts.get(saved?.data.consolidation?.targetId ?? "")?.data.name ??
      saved?.data.name ??
      "Account unavailable"
    );
  };
  const producer = (id: string) => members.get(id) ?? "Former team member";
  return {
    ...report,
    byProducer: report.byProducer.map((g) => ({ ...g, label: producer(g.key) })),
    account,
    producer,
  };
}
export type PipelineView = ReturnType<typeof pipelineView>;

export const inFocus = (o: PipelineOutcome, focus: Focus | null) =>
  !focus ||
  (focus.by === "producer"
    ? o.producerId === focus.key
    : focus.by === "reason"
      ? o.stage === "lost" && (o.lossReason ?? "") === focus.key
      : fold(o[focus.by]) === focus.key);

const dollars = (cents: number | null) =>
  cents === null ? "" : (cents / 100).toFixed(2);

export function outcomeCsv(view: PipelineView, rows: PipelineOutcome[]) {
  return [
    [
      "Account",
      "Opportunity",
      "Line",
      "Producer",
      "Source",
      "Outcome",
      "Closed",
      "Loss reason",
      "Written reason",
      "Issued carrier",
      "Issued premium",
      "Lowest quote",
    ],
    ...rows.map((o) => [
      view.account(o.accountId),
      o.title,
      o.line,
      view.producer(o.producerId),
      o.source,
      o.stage === "won" ? "Won" : "Lost",
      o.closedOn,
      o.stage === "lost" ? reasonLabel(o) : "",
      o.reason,
      o.carrier,
      o.stage === "won" ? dollars(o.premiumCents) : "",
      o.stage === "lost" ? dollars(o.premiumCents) : "",
    ]),
  ];
}

export function expiringCsv(view: PipelineView, rows: PipelineExpiring[]) {
  return [
    [
      "Account",
      "Opportunity",
      "Line",
      "Producer",
      "Current carrier",
      "Current premium",
      "Next expiration",
      "Expiration basis",
      "Lost on",
      "Loss reason",
      "Do not contact",
    ],
    ...rows.map((e) => [
      view.account(e.accountId),
      e.title,
      e.line,
      view.producer(e.producerId),
      e.currentCarrier,
      dollars(e.currentPremiumCents),
      e.expires,
      basisLabel[e.basis],
      e.closedOn,
      reasonLabel(e),
      e.doNotContact ? "Yes" : "",
    ]),
  ];
}

/** The months shown, each with what is coming up in it. */
export function expiringMonths(report: Pick<PipelineReport, "expiring">) {
  const { from, rows } = report.expiring;
  const start = Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7)) - 1;
  return Array.from({ length: 12 }, (_, i) => {
    const at = start + i;
    const month = `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
    const inMonth = rows.filter((r) => r.month === month);
    return {
      month,
      count: inMonth.length,
      contactable: inMonth.filter((r) => !r.doNotContact).length,
    };
  });
}
