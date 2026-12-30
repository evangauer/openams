import { datePrefix } from "../date-search";
import type { PortalPolicy, PortalRequest } from "./api";

export const isCurrent = (policy: PortalPolicy) =>
  policy.status === "active" || policy.status === "scheduled";

const shownEnd = (p: PortalPolicy) => p.notice?.date ?? p.expirationDate;

// Only the terms and notices already shared with this client. A term end
// is a date on the record, not a prediction about what happens next.
export function byTermEnd(a: PortalPolicy, b: PortalPolicy) {
  if (isCurrent(a) !== isCurrent(b)) return isCurrent(a) ? -1 : 1;
  if (!isCurrent(a)) return b.expirationDate.localeCompare(a.expirationDate);
  return shownEnd(a).localeCompare(shownEnd(b));
}

/** Notices have their own, more specific prompt on the overview. */
export function nextTermEnd(policies: PortalPolicy[]) {
  let end = "";
  for (const policy of policies) {
    if (policy.notice) return null;
    if (policy.renewalPrompt && (!end || policy.expirationDate < end))
      end = policy.expirationDate;
  }
  if (!end) return null;
  // The shortcut opens all current terms sharing this date, even if only
  // some of them still have a renewal question.
  const count = policies.filter(
    (p) => isCurrent(p) && p.expirationDate === end,
  ).length;
  return { end, count };
}

const numberKey = (value: string) => value.toLowerCase().replace(/[\s-]/g, "");

/** Same calendar inputs as Accounts, scoped to the dates shown in these rows. */
export function policyMatches(query: string) {
  const text = query.trim().toLowerCase();
  const prefix = datePrefix(text);
  const number = numberKey(text);
  return (p: PortalPolicy) =>
    Boolean(prefix && shownEnd(p).startsWith(prefix)) ||
    `${p.line} ${p.carrier} ${p.number}`.toLowerCase().includes(text) ||
    Boolean(number && numberKey(p.number).includes(number));
}

export const waitingFirst = (a: PortalRequest, b: PortalRequest) =>
  Number(b.status === "waiting") - Number(a.status === "waiting");
