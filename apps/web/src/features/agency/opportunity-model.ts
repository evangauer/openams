import {
  AmsDate,
  AmsCents,
  outstandingRequirements,
  type AmsData,
} from "@openams/contracts";
import { bindingTask, currentBinding } from "./binding-model";
import { dateLabel, money, type AmsRecord } from "./model";

export type Opportunity = AmsRecord<"opportunities">;
export type Market = Opportunity["data"]["markets"][number];
export type Intake = AmsRecord<"formsubmissions">;

export const stageLabels: Record<Opportunity["data"]["stage"], string> = {
  received: "Received",
  gathering: "Gathering information",
  ready: "Ready to market",
  submitted: "Submitted",
  quoted: "Quoted",
  presented: "Presented",
  won: "Won",
  lost: "Lost",
};

export function dollarsToCents(value: string) {
  return value.trim() ? Math.round(Number(value) * 100) : null;
}

export function currentCoverage(
  intake: Intake["data"] | undefined,
  lineId: string,
) {
  const line = intake?.lines.find((l) => l.id === lineId);
  // Only prefill the chosen catalog line. Other answers remain in the original intake.
  const answers = line
    ? intake?.sections.find((s) => s.id === `${line.id}_current`)?.items[0]
        ?.answers
    : undefined;
  const read = (id: string, type: string) => {
    const value = answers?.find((a) => a.id === id && a.type === type)?.value;
    return typeof value === "string" ? value : "";
  };
  const premium = read("premium", "currency");
  const cents = /^\d+(\.\d{1,2})?$/.test(premium)
    ? dollarsToCents(premium)
    : null;
  return {
    line: line?.label || "",
    expirationDate: AmsDate.safeParse(read("expires", "date")).data ?? null,
    currentCarrier: read("carrier", "text").slice(0, 500),
    currentPremiumCents: AmsCents.safeParse(cents).data ?? null,
  };
}

export function quotedMarkets(markets: Market[]) {
  return markets
    .filter(
      (m): m is Market & { premiumCents: number } =>
        m.status === "quoted" && m.premiumCents !== null,
    )
    .sort((a, b) => a.premiumCents - b.premiumCents);
}

export function nextStep(deal: Opportunity["data"], task?: AmsData<"tasks">) {
  if (deal.stage === "won") return "Issued term linked";
  if (deal.stage === "lost") {
    if (deal.followUp?.mode === "do_not_contact") return "Do not contact";
    if (!task) return "Check follow-up task";
    return task.status === "done"
      ? "Follow-up completed"
      : `Review ${dateLabel(task.dueDate)}`;
  }
  const binding = currentBinding(deal);
  if (binding) return bindingTask(binding);
  if (deal.missingInfo) return deal.missingInfo;
  const open = outstandingRequirements(deal.preparation);
  if (open.length) {
    const first = open.sort((a, b) =>
      (a.dueDate || "9999").localeCompare(b.dueDate || "9999"),
    )[0];
    return [
      first.label,
      first.dueDate && `due ${dateLabel(first.dueDate)}`,
      open.length > 1 && `+${open.length - 1} more`,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const firstDue = deal.markets
    .flatMap((m) =>
      m.status === "submitted" && m.tracking?.followUpOn
        ? [{ carrier: m.carrier, date: m.tracking.followUpOn }]
        : [],
    )
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (firstDue)
    return `${firstDue.carrier} · follow up ${dateLabel(firstDue.date)}`;
  const waiting = deal.markets.filter((m) => m.status === "submitted").length;
  if (waiting)
    return `Awaiting ${waiting} ${waiting === 1 ? "response" : "responses"}`;
  const quotes = quotedMarkets(deal.markets);
  if (quotes.length)
    return `${quotes.length} ${quotes.length === 1 ? "quote" : "quotes"} from ${money(quotes[0].premiumCents)}`;
  if (deal.markets.some((m) => m.status === "planned"))
    return "Review planned markets";
  if (deal.markets.length) return "Review market responses";
  return deal.stage === "ready" ? "Choose markets" : "Review intake";
}
