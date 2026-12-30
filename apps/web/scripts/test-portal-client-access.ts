import assert from "node:assert/strict";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PortalStaffPage } from "@openams/contracts";
import { AccessPage } from "../src/features/portal/service-pages";

const page: PortalStaffPage = {
  actor: { name: "Alex", role: "admin" },
  agencyName: "Sample Agency",
  client: null,
  accounts: [],
  grants: [],
  documents: [],
  members: [],
  policies: [],
  requests: [],
  nextCursor: null,
};
const portal: NonNullable<PortalStaffPage["portal"]> = {
  site: "sample",
  url: "https://agency.example/portal/sample",
  uploads: false,
  brand: {
    site: "sample", name: "Sample Agency", shortName: "Sample", accent: "ocean",
    logo: null, supportEmail: "support@agency.example", supportPhone: "",
    privacyUrl: "https://agency.example/privacy", termsUrl: "https://agency.example/terms",
    published: true, version: 1,
  },
};
const render = (
  data: Partial<PortalStaffPage>,
  props: Partial<Omit<ComponentProps<typeof AccessPage>, "data">> = {},
) => renderToStaticMarkup(createElement(AccessPage, {
  hosted: true, hasPreviousPage: false, openSettings() {}, changed: async () => {},
  lookup: { email: "", accountId: "" }, search() {}, ...props,
  data: { ...page, ...data },
}));

// A missing brand is expected before the first save on a hosted workspace.
const setup = render({});
assert.match(setup, /Open portal settings/);
assert.match(setup, /one year/);
assert.doesNotMatch(setup, /Invite a client|Local access|<table|Find access/);
const manager = render({ actor: { name: "Jordan", role: "manager" } });
assert.match(manager, /An administrator must open/);
assert.doesNotMatch(manager, /Open portal settings|Invite a client/);
const local = render({}, { hosted: false });
assert.match(local, /Local access lasts 30 days/);
assert.match(local, /Invite a client/);
assert.doesNotMatch(local, /Open portal settings/);

const first = render({ portal });
assert.match(first, /No clients invited yet/);
assert.match(first, /No email goes out automatically/);
assert.equal(first.match(/Invite a client/g)?.length, 1);
assert.doesNotMatch(first, /<table|Find access|No matching/);
assert.match(render({ portal: { ...portal, mail: true } }), /email queue/);
assert.doesNotMatch(render({ portal: { ...portal, readOnly: true } }), /Invite a client/);

const lookup = { email: "sample@example.test", accountId: "" };
const noMatch = render({ portal }, { lookup });
assert.match(noMatch, /No matching contacts<\/h2>/);
assert.doesNotMatch(noMatch, /No clients invited|<table|earlier results/);
assert.equal(noMatch.match(/Clear filters/g)?.length, 1);
assert.match(render({ portal, nextCursor: "next" }, { lookup }), /next page/);
assert.match(render({ portal }, { lookup, hasPreviousPage: true }), /earlier results/);

// A closed site still has grants that staff can review and revoke.
const closed = render({
  portal: { ...portal, brand: { ...portal.brand, published: false } },
  grants: [{
    id: "invitation", accountId: "sample", name: "Sam", email: "sam@example.test",
    createdAt: "2026-01-01", expiresAt: "2027-01-01", inviteExpiresAt: "2026-01-02",
    state: "invite_expired", revokedAt: null,
  }],
});
assert.match(closed, /Your client portal is closed/);
assert.match(closed, /Revoke access/);
assert.doesNotMatch(closed, /Invite a client|Reissue invitation/);
console.log("Client access: setup, publication, roles, email delivery, filters and paging passed.");
