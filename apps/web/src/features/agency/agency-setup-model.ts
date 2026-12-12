// Rules for the sign-in card and the "Create your agency" form (hosted-identity.tsx).
import type { IdentityMe } from "./identity-model";
import type { SetupSuggestion } from "./setup-suggestion";

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * What "Agency name" starts with: the name a link suggested, except one of the person's own
 * agencies already has it. A link kept from an earlier visit would otherwise make adding
 * another agency one click away from a duplicate.
 */
export function suggestedAgencyName(
  me: Pick<IdentityMe, "membership" | "memberships">,
  suggestion: Pick<SetupSuggestion, "agencyName"> | null,
) {
  const name = suggestion?.agencyName ?? "";
  if (!name.trim()) return "";
  const own = [me.membership, ...(me.memberships ?? [])].flatMap((entry) => entry ? [entry.agencyName] : []);
  return own.some((agency) => sameName(agency, name)) ? "" : name;
}

/** The US zones, first in the time zone list, by the names people use for them. */
export const US_TIME_ZONES = [
  { value: "America/New_York", label: "Eastern — New York" },
  { value: "America/Chicago", label: "Central — Chicago" },
  { value: "America/Denver", label: "Mountain — Denver" },
  { value: "America/Phoenix", label: "Arizona — Phoenix" },
  { value: "America/Los_Angeles", label: "Pacific — Los Angeles" },
  { value: "America/Anchorage", label: "Alaska — Anchorage" },
  { value: "Pacific/Honolulu", label: "Hawaii — Honolulu" },
  { value: "America/Puerto_Rico", label: "Atlantic — Puerto Rico" },
] as const;

/**
 * The time zone choices: the US zones, then every other zone this browser knows, by its IANA
 * name. A selected zone missing from both (an older browser) leads the others, so it stays chosen.
 */
export function timeZoneOptions(supported: readonly string[], selected: string) {
  const us = new Set<string>(US_TIME_ZONES.map(({ value }) => value));
  const others = supported.filter((zone) => !us.has(zone));
  if (selected && !us.has(selected) && !others.includes(selected)) others.unshift(selected);
  return {
    us: US_TIME_ZONES,
    others: others.map((value) => ({ value, label: value.replaceAll("_", " ") })),
  };
}

/** The line under the sign-in button: who signs in here, for this deployment's sign-up mode. */
export function signInHelp(signup: IdentityMe["signup"]) {
  if (signup === "open") return "New to OpenAMS? The same link lets you create your agency or accept an invitation.";
  if (signup === "admin") return "Joining your agency? Use the email address your invitation was sent to.";
  return "Sign in to open your agency or accept an invitation.";
}
