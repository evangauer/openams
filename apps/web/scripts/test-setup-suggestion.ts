import assert from "node:assert/strict";
import {
  cleanSuggestedName,
  decodeSetupSuggestion,
  encodeSetupSuggestion,
  linkParams,
  parseSetupSuggestion,
  SUGGESTED_NAME_MAX,
  withoutSetupSuggestion,
} from "../src/features/agency/setup-suggestion";

// A link may suggest an agency name and an email; both are optional.
assert.deepEqual(parseSetupSuggestion("?agency=Harbor%20Agency&email=Sam%40Harbor.example"), {
  agencyName: "Harbor Agency",
  email: "sam@harbor.example",
});
assert.deepEqual(parseSetupSuggestion("?agency=%20Harbor%20%20Agency%20"), { agencyName: "Harbor Agency" });
assert.deepEqual(parseSetupSuggestion("?email=sam@harbor.example"), { email: "sam@harbor.example" });
assert.equal(parseSetupSuggestion(""), null);
assert.equal(parseSetupSuggestion("?scheme=dusk"), null);

// Malformed or oversized values are ignored, not trimmed into something else.
assert.equal(parseSetupSuggestion(`?agency=${"a".repeat(121)}`), null);
assert.equal(parseSetupSuggestion("?email=not-an-email"), null);
assert.equal(parseSetupSuggestion("?email=%3Cscript%3E@x.example"), null);
assert.deepEqual(parseSetupSuggestion("?agency=Harbor%0AAgency%E2%80%AE"), { agencyName: "Harbor Agency" });
assert.deepEqual(parseSetupSuggestion("?agency=Harbor&email=bad"), { agencyName: "Harbor" });

// Kept for a day, so sign-in can finish from the emailed link in another tab.
const now = Date.UTC(2026, 0, 15, 12);
const stored = encodeSetupSuggestion({ agencyName: "Harbor Agency", email: "sam@harbor.example" }, now);
assert.deepEqual(decodeSetupSuggestion(stored, now + 60 * 60 * 1000), {
  agencyName: "Harbor Agency",
  email: "sam@harbor.example",
});
assert.equal(decodeSetupSuggestion(stored, now + 25 * 60 * 60 * 1000), null);
assert.equal(decodeSetupSuggestion(stored, now - 2 * 60 * 1000), null, "a time in the future isn't trusted");
assert.equal(decodeSetupSuggestion(null, now), null);
assert.equal(decodeSetupSuggestion("{not json", now), null);
assert.equal(decodeSetupSuggestion(JSON.stringify({ agencyName: "Harbor" }), now), null, "no savedAt");
// Stored values are checked again on the way out.
assert.equal(
  decodeSetupSuggestion(JSON.stringify({ agencyName: "a".repeat(500), savedAt: now }), now),
  null,
);

// The suggestion leaves the address bar; everything else stays.
assert.equal(
  withoutSetupSuggestion("https://ams.example/?agency=Harbor&scheme=dusk&email=sam%40harbor.example#top"),
  "https://ams.example/?scheme=dusk#top",
);
assert.equal(withoutSetupSuggestion("https://ams.example/?agency=Harbor"), "https://ams.example/");

// Newer links put the suggestion in the fragment, which wins over the query; a route
// fragment carries no parameters.
assert.deepEqual(
  parseSetupSuggestion(linkParams("https://ams.example/?agency=Old#agency=Harbor&email=sam%40harbor.example").toString()),
  { agencyName: "Harbor", email: "sam@harbor.example" },
);
assert.equal(linkParams("https://ams.example/#app/listing").toString(), "");
assert.equal(
  withoutSetupSuggestion("https://ams.example/?scheme=dusk#agency=Harbor&email=sam%40harbor.example"),
  "https://ams.example/?scheme=dusk",
);
assert.equal(withoutSetupSuggestion("https://ams.example/#app/listing"), "https://ams.example/#app/listing");

// The person's own name (`name`) prefills "Your name". It is read like `agency` and `email`
// (fragment first, then the query), cleaned, and cut to 120 characters rather than dropped.
assert.deepEqual(parseSetupSuggestion("?name=%20Sam%20%20Lee%0A%E2%80%AE"), { displayName: "Sam Lee" });
assert.deepEqual(
  parseSetupSuggestion(linkParams("https://ams.example/?name=Query+Name#agency=Harbor&email=sam%40harbor.example&name=Sam+Lee").toString()),
  { agencyName: "Harbor", email: "sam@harbor.example", displayName: "Sam Lee" },
);
assert.deepEqual(parseSetupSuggestion(linkParams("https://ams.example/?name=Sam+Lee").toString()), { displayName: "Sam Lee" });
assert.equal(parseSetupSuggestion("?name=%20%0A%20"), null);
const long = `${"Name ".repeat(30)}Tail`;
assert.equal(parseSetupSuggestion(`?name=${encodeURIComponent(long)}`)?.displayName, "Name ".repeat(24).trimEnd());
assert.equal(parseSetupSuggestion(`?name=${"n".repeat(500)}`)?.displayName, "n".repeat(SUGGESTED_NAME_MAX));
// A cut never leaves half of a character behind.
assert.equal(cleanSuggestedName(`${"n".repeat(119)}\u{1F600}`), "n".repeat(119));
assert.equal(cleanSuggestedName(42), null);
// Markup is just text: it is kept as typed and only ever rendered as a field value.
assert.equal(cleanSuggestedName("<b>Sam</b>"), "<b>Sam</b>");
// Kept and re-checked with the rest of the suggestion; it leaves the address bar too.
const named = encodeSetupSuggestion({ email: "sam@harbor.example", displayName: "Sam Lee" }, now);
assert.deepEqual(decodeSetupSuggestion(named, now), { email: "sam@harbor.example", displayName: "Sam Lee" });
assert.equal(
  decodeSetupSuggestion(JSON.stringify({ displayName: ` ${"x".repeat(300)} `, savedAt: now }), now)?.displayName,
  "x".repeat(SUGGESTED_NAME_MAX),
);
assert.equal(
  withoutSetupSuggestion("https://ams.example/?name=Sam&scheme=dusk#agency=Harbor&name=Sam+Lee"),
  "https://ams.example/?scheme=dusk",
);

const zone = "America/New_York";
assert.deepEqual(parseSetupSuggestion(`?tz=${zone}`), { timeZone: zone });
assert.deepEqual(parseSetupSuggestion("?tz=UTC"), { timeZone: "UTC" });
for (const invalid of ["Not/A_Zone", "%2B05:30", "a".repeat(101), ""]) {
  assert.equal(parseSetupSuggestion(`?tz=${invalid}`), null);
}
const withZone = "https://ams.example/?tz=UTC&scheme=dusk#tz=America%2FNew_York&name=Sam+Lee";
assert.deepEqual(parseSetupSuggestion(linkParams(withZone).toString()), {
  displayName: "Sam Lee", timeZone: zone,
});
assert.equal(withoutSetupSuggestion(withZone), "https://ams.example/?scheme=dusk");
assert.deepEqual(decodeSetupSuggestion(encodeSetupSuggestion({ timeZone: zone }, now), now), { timeZone: zone });
assert.deepEqual(decodeSetupSuggestion(JSON.stringify({ agencyName: "Harbor", timeZone: 42, savedAt: now }), now), {
  agencyName: "Harbor",
});

console.log("Setup suggestion checks passed.");
