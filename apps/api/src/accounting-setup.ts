import { z } from "zod";
import {
  AmsAccountingSchema,
  AmsDate,
  type AmsData,
  type AmsRecord,
  type AmsRole,
} from "@openams/contracts";
import type { Ledger } from "./ledger.js";
import { AmsError } from "./repository.js";
import { parseAms } from "./service.js";

type Settings = AmsData<"accounting">;
export interface AccountingSetup extends Pick<
  Ledger,
  "save" | "reason" | "today" | "now"
> {
  actor: { userId: string; role: AmsRole };
  members: { id: string }[];
}
const { producers, accountNames, exports: exportLog } = AmsAccountingSchema.shape;
/** Only what is sent changes, so neither has a default here. */
const setup = z
  .object({
    producers: producers.unwrap().optional(),
    accountNames: accountNames.unwrap().optional(),
  })
  .strict();
const exported = exportLog.unwrap().element.omit({ by: true, at: true });
/** Logs keep the latest entries; the audit history has them all. */
const latest = <T>(items: T[]) => items.slice(-100);

/** Rates and account names, month close and the export log: the "agency" record. */
export async function changeAccounting(
  ctx: AccountingSetup,
  action: string,
  current: AmsRecord<"accounting"> | null,
  data: unknown,
) {
  const before = current?.data ?? AmsAccountingSchema.parse({});
  const stamp = { by: ctx.actor.userId, at: ctx.now };
  const manages = ["admin", "manager"].includes(ctx.actor.role);
  let next: Settings;
  if (action === "accounting.configure") {
    const change = parseAms(setup, data);
    if (change.producers) {
      if (!manages)
        throw new AmsError(
          403,
          "permission_denied",
          "An administrator or manager sets producer rates.",
        );
      const keys = change.producers.map(
        (rate) => `${rate.producerId} ${rate.from ?? ""}`,
      );
      if (new Set(keys).size !== keys.length)
        throw new AmsError(
          422,
          "duplicate_rate",
          "A producer has two rates that start on the same day.",
        );
      const known = new Set([
        ...ctx.members.map((member) => member.id),
        ...before.producers.map((rate) => rate.producerId),
      ]);
      if (change.producers.some((rate) => !known.has(rate.producerId)))
        throw new AmsError(
          422,
          "invalid_owner",
          "Choose producers from this agency's team.",
        );
    }
    next = { ...before, ...change };
  } else if (action === "accounting.close") {
    const { through } = parseAms(z.object({ through: AmsDate }).strict(), data);
    if (through >= ctx.today)
      throw new AmsError(
        422,
        "invalid_date",
        "Close through a day that has passed.",
      );
    if (before.closedThrough && through <= before.closedThrough)
      throw new AmsError(
        409,
        "already_closed",
        `The books are already closed through ${before.closedThrough}.`,
      );
    next = {
      ...before,
      closedThrough: through,
      closes: latest([
        ...before.closes,
        { action: "close", through, ...stamp, reason: "" },
      ]),
    };
  } else if (action === "accounting.reopen") {
    const { through } = parseAms(
      z.object({ through: AmsDate.nullable() }).strict(),
      data,
    );
    if (!manages)
      throw new AmsError(
        403,
        "permission_denied",
        "An administrator or manager reopens a closed month.",
      );
    if (!before.closedThrough || (through && through >= before.closedThrough))
      throw new AmsError(
        409,
        "not_closed",
        "Choose a day before the books are closed through.",
      );
    next = {
      ...before,
      closedThrough: through,
      closes: latest([
        ...before.closes,
        {
          action: "reopen",
          through,
          ...stamp,
          reason: ctx.reason().slice(0, 500),
        },
      ]),
    };
  } else {
    const file = parseAms(exported, data);
    if (file.from > file.through)
      throw new AmsError(422, "invalid_date", "The range ends before it starts.");
    next = {
      ...before,
      exports: latest([...before.exports, { ...file, ...stamp }]),
    };
  }
  await ctx.save("accounting", next, current ?? undefined, { id: "agency" });
}
/** Refuses a posting on a day that was closed. */
export function requireOpen(settings: Settings | undefined, date: string) {
  const { closedThrough } = settings ?? {};
  if (closedThrough && date <= closedThrough)
    throw new AmsError(
      409,
      "period_closed",
      `The books are closed through ${closedThrough}. Use a later date, or have a manager reopen them.`,
    );
}
