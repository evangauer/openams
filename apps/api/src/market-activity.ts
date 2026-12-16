import {
  amsCalendarDate,
  availableMarketActions,
  type AmsData,
  type AmsMarketAction,
  type AmsRecord,
} from "@openams/contracts";
import { AmsError, type AmsTransaction } from "./repository.js";

type Opportunity = AmsRecord<"opportunities">;
type Market = Opportunity["data"]["markets"][number];

// A schedule cannot be invented, transferred to a different market, or
// silently discarded by an ordinary opportunity edit.
export function checkTrackedMarkets(markets: Market[], prior: Market[]) {
  for (const market of markets) {
    const old = prior.find((row) => row.id === market.id);
    if (!old?.tracking && !market.tracking) continue;
    if (
      !old?.tracking ||
      !market.tracking ||
      market.tracking.activityId !== old.tracking.activityId ||
      market.tracking.followUpOn !== old.tracking.followUpOn ||
      market.tracking.lastContactOn !== old.tracking.lastContactOn ||
      market.carrier !== old.carrier ||
      market.submittedOn !== old.submittedOn ||
      market.status !== old.status ||
      market.premiumCents !== old.premiumCents ||
      market.terms !== old.terms
    )
      throw new AmsError(
        409,
        "market_tracking",
        "Use market activity to record changes to a tracked submission.",
      );
  }
}

export function recordMarketActivity(
  deal: Opportunity,
  action: AmsMarketAction,
  activityId: string,
  today: string,
): AmsData<"opportunities"> {
  const market = deal.data.markets.find((m) => m.id === action.marketId);
  if (
    deal.data.closedAt ||
    !market ||
    !availableMarketActions(market.status).includes(action.type)
  )
    throw new AmsError(
      409,
      "market_status",
      "Choose an available action for this open opportunity and market.",
    );

  const followUpOn = "followUpOn" in action ? action.followUpOn : null;
  if (followUpOn && followUpOn < today)
    throw new AmsError(
      422,
      "past_follow_up",
      "Choose today or a future follow-up date.",
    );
  const last = market.tracking?.lastContactOn ?? market.submittedOn;
  const lastContactOn = action.type === "schedule" ? last : action.occurredOn;
  if (!lastContactOn || lastContactOn > today || (last && lastContactOn < last))
    throw new AmsError(
      422,
      "market_date",
      "Use the last recorded contact date or later, through today.",
    );

  const next: Market = {
    ...market,
    tracking: { activityId, followUpOn, lastContactOn },
  };
  switch (action.type) {
    case "submission":
      next.submittedOn = action.occurredOn;
      next.reference = action.reference;
      next.status = "submitted";
      break;
    case "quoted":
      next.status = "quoted";
      next.premiumCents = action.premiumCents;
      next.terms = action.terms;
      break;
    case "declined":
    case "withdrawn":
      next.status = action.type;
      if (action.type === "declined") next.terms = action.note;
      break;
  }
  const markets = deal.data.markets.map((row) =>
    row.id === next.id ? next : row,
  );
  let stage = deal.data.stage;
  if (
    action.type === "submission" &&
    ["received", "gathering", "ready"].includes(stage)
  )
    stage = "submitted";
  if (action.type === "quoted" && stage !== "presented") stage = "quoted";
  if (
    action.type === "withdrawn" &&
    ["quoted", "presented"].includes(stage) &&
    !markets.some((m) => m.status === "quoted")
  )
    stage = "submitted";
  return { ...deal.data, stage, markets };
}

export async function verifyMarketPacket(
  tx: AmsTransaction,
  deal: Opportunity,
  action: Extract<AmsMarketAction, { type: "submission" }>,
  file: AmsRecord<"documents">,
  timeZone: string,
  sameAccount: (left: string, right: string) => Promise<boolean>,
) {
  const output = file.data.submissionOutput;
  const invalid = () =>
    new AmsError(
      422,
      "market_packet",
      "Select a packet saved for this opportunity and market on or before the submission date.",
    );
  if (
    !output ||
    output.type !== "application" ||
    output.opportunityId !== deal.id ||
    output.marketIds.length !== 1 ||
    output.marketIds[0] !== action.marketId ||
    amsCalendarDate(new Date(file.createdAt), timeZone) > action.occurredOn ||
    !(await sameAccount(file.data.accountId, deal.data.accountId))
  )
    throw invalid();
  // The ID survives renaming a planned destination. Check the actual
  // addressee at preparation time while allowing older packet revisions.
  const source = (await tx.revision(
    "opportunities",
    deal.id,
    output.sourceRevision,
  )) as Opportunity | null;
  const destination = source?.data.markets.find(
    (m) => m.id === action.marketId,
  );
  if (
    !destination ||
    destination.carrier !==
      deal.data.markets.find((m) => m.id === action.marketId)?.carrier
  )
    throw invalid();
  return {
    name: file.data.name,
    sha256: file.data.sha256,
    sourceRevision: output.sourceRevision,
  };
}
