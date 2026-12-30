"use client";
import { useState } from "react";
import {
  ArrowRight,
  Building2,
  Car,
  ChevronRight,
  Download,
  FileBadge,
  HardHat,
  IdCard,
  Mail,
  MapPin,
  MessageCircle,
  Pencil,
  Phone,
  Shield,
  TriangleAlert,
  Umbrella,
  UserRound,
} from "lucide-react";
import {
  agencyOf,
  date,
  day,
  money,
  initials,
  kindLabels,
  downloadAccount,
  downloadIdCards,
  type NewRequest,
  type PortalActions,
  type PortalDocument,
  type PortalPolicy,
  type PortalRequest,
  type PortalSnapshot,
} from "./api";
import { Drawer, Empty, SearchBox, Status } from "./primitives";
import type { PortalBrand, PortalIdCardOffer } from "@openams/contracts";
import { DocumentList } from "./documents-page";
import {
  CertificateIssuer,
  IdCardPicker,
  idCardFile,
  readyCertificates,
  readyIdCards,
} from "./self-service-client";

function PolicyIcon({ line }: { line: string }) {
  const Icon = /auto/i.test(line)
    ? Car
    : /comp/i.test(line)
      ? HardHat
      : /umbrella|excess/i.test(line)
        ? Umbrella
        : Shield;
  return <Icon size={24} strokeWidth={1.6} />;
}
const isCurrent = (policy: PortalPolicy) =>
  ["active", "scheduled"].includes(policy.status);
/** What the end of the term means. A cancelled policy stopped before it. */
const termLabel = (policy: PortalPolicy) =>
  isCurrent(policy)
    ? "Term ends"
    : policy.status === "cancelled"
      ? "Term was to end"
      : "Term ended";
/** An end the agency chose to show before it happens, in the client's words. */
const noticeText = ({ notice }: PortalPolicy) =>
  notice &&
  (notice.kind === "cancellation"
    ? `Cancellation set for ${day(notice.date)}`
    : `Will not renew after ${day(notice.date)}`);

function PolicyRows({
  policies,
  select,
  empty,
}: {
  policies: PortalPolicy[];
  select: (policy: PortalPolicy) => void;
  empty?: { title: string; body: string };
}) {
  return (
    <div className="cp-list">
      {policies.map((p) => (
        <button className="cp-policy-row" key={p.id} onClick={() => select(p)}>
          <span className="cp-policy-icon">
            <PolicyIcon line={p.line} />
          </span>
          <div className="cp-policy-name">
            <strong>{p.line}</strong>
            <span>
              {p.carrier}&nbsp;· <span className="cp-number">{p.number}</span>
            </span>
            <span className="cp-policy-term">
              {termLabel(p)} {day(p.expirationDate)}
            </span>
            {p.notice && (
              <span className="cp-policy-notice">{noticeText(p)}</span>
            )}
          </div>
          <Status status={p.status} />
          <div className="cp-policy-date">
            <small>{termLabel(p)}</small>
            <span>{date(p.expirationDate)}</span>
          </div>
          <ChevronRight size={17} />
        </button>
      ))}
      {!policies.length && (
        <Empty title={empty?.title ?? "No policies to show yet"}>
          {empty?.body ?? "Your agency will share policy information here."}
        </Empty>
      )}
    </div>
  );
}
function PolicyDetail({
  policy,
  documents,
  idCard,
  onClose,
  create,
}: {
  policy: PortalPolicy;
  /** Files the agency shared that are filed to this policy. */
  documents: PortalDocument[];
  /** Present when the agency offers ID cards for this policy. */
  idCard?: PortalIdCardOffer;
  onClose: () => void;
  create: (input: NewRequest) => void;
}) {
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState("");
  const ask = (input: NewRequest) => {
    onClose();
    create({ policyId: policy.id, ...input });
  };
  return (
    <Drawer
      title={policy.line}
      description={`${policy.carrier}\u00a0· ${policy.number}`}
      onClose={onClose}
    >
      <div className="cp-drawer-body">
        {policy.notice && (
          <div className="cp-policy-alert" role="note">
            <TriangleAlert size={20} />
            <div>
              <strong>{noticeText(policy)}</strong>
              <p>
                {policy.notice.kind === "cancellation"
                  ? "This is on your agency's records. Contact your team if you have questions or have already taken care of it."
                  : "This is on your agency's records. Your team can help you replace the coverage."}
              </p>
              <button
                className="cp-text-button"
                onClick={() =>
                  ask({
                    kind: "message",
                    subject:
                      policy.notice!.kind === "cancellation"
                        ? "Question about my cancellation notice"
                        : "Question about my policy not renewing",
                  })
                }
              >
                Message your team
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
        )}
        <dl className="cp-facts">
          <div>
            <dt>Status</dt>
            <dd>
              <Status status={policy.status} />
            </dd>
          </div>
          <div>
            <dt>Policy term</dt>
            <dd>
              {day(policy.effectiveDate)} to {day(policy.expirationDate)}
            </dd>
          </div>
          <div>
            <dt>Term premium</dt>
            <dd>{money(policy.premiumCents)}</dd>
          </div>
          <div>
            <dt>Billing</dt>
            <dd>
              {policy.billing === "direct"
                ? "Billed by your carrier"
                : "Billed by your agency"}
            </dd>
          </div>
        </dl>
        <p className="cp-policy-source">
          From your agency's records
          {policy.recordUpdatedAt &&
            `, updated ${date(policy.recordUpdatedAt)}`}
          . Your carrier may have more recent information.{" "}
          <button
            className="cp-text-button"
            onClick={() =>
              ask({
                kind: "message",
                subject: "Please confirm my policy status",
              })
            }
          >
            Ask about status
          </button>
        </p>
        <section>
          <h3>Coverage</h3>
          {policy.coverages.length ? (
            <div className="cp-coverage-list">
              {policy.coverages.map((c, i) => (
                <div key={i}>
                  <strong>{c.name}</strong>
                  <span>{c.limit || "See policy"}</span>
                  {c.deductible && <small>{c.deductible} deductible</small>}
                </div>
              ))}
            </div>
          ) : (
            <p className="cp-muted">
              See your policy documents for limits and deductibles.
            </p>
          )}
        </section>
        {documents.length > 0 && (
          <section>
            <h3>Documents</h3>
            <DocumentList documents={documents} compact />
          </section>
        )}
        <section className="cp-policy-actions">
          {idCard && (
            <button
              className="cp-button cp-primary"
              disabled={cardBusy}
              onClick={() => {
                setCardBusy(true);
                setCardError("");
                void downloadIdCards(idCard.policyId, idCardFile(idCard))
                  .catch((e: Error) => setCardError(e.message))
                  .finally(() => setCardBusy(false));
              }}
            >
              <IdCard size={17} />
              {cardBusy ? "Preparing…" : "Download ID cards"}
            </button>
          )}
          {cardError && (
            <p className="cp-error" role="alert">
              {cardError}
            </p>
          )}
          <button
            className={`cp-button ${idCard ? "" : "cp-primary"}`}
            onClick={() => ask({ kind: "change" })}
          >
            <Pencil size={16} />
            Request a change
          </button>
          <button
            className="cp-button"
            onClick={() => ask({ kind: "billing" })}
          >
            <MessageCircle size={16} />
            Ask a billing question
          </button>
        </section>
        <p className="cp-help-text">
          Your policy documents govern coverage. A request alone does not change
          or bind coverage.
        </p>
      </div>
    </Drawer>
  );
}
/** One request in a list: what it is, when it last moved, and where it stands. */
function RequestRow({
  request,
  select,
}: {
  request: PortalRequest;
  select: (request: PortalRequest) => void;
}) {
  return (
    <button className="cp-request-row" onClick={() => select(request)}>
      <div>
        <strong>{request.title}</strong>
        <span>
          {kindLabels[request.kind]}&nbsp;· Updated {day(request.updatedAt)}
        </span>
      </div>
      <Status status={request.status} />
      <ChevronRight size={17} />
    </button>
  );
}
function QuickAction({
  icon,
  title,
  text,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
  onClick: () => void;
}) {
  return (
    <button onClick={onClick}>
      {icon}
      <span>
        <strong>{title}</strong>
        <small>{text}</small>
      </span>
      <ArrowRight size={16} />
    </button>
  );
}
export function ClientOverview({
  data,
  brand,
  actions,
}: {
  data: PortalSnapshot;
  /** The agency's own name, mark and contact details, once it has set them. */
  brand?: PortalBrand;
  actions: PortalActions;
}) {
  const [policy, setPolicy] = useState<PortalPolicy | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [picking, setPicking] = useState(false);
  const certificates = readyCertificates(data);
  const cards = readyIdCards(data);
  const needsReply = data.requests.find((r) => r.status === "waiting");
  const ending = data.policies.filter((p) => p.notice);
  // Current coverage first; an ended term only fills the space that is left.
  const policies = [...data.policies]
    .sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)))
    .slice(0, 4);
  const hasAuto = data.policies.some((p) => /auto/i.test(p.line));
  const agency = brand?.name || agencyOf(data.agencyName);
  return (
    <>
      {needsReply && (
        <button
          className="cp-attention"
          onClick={() => actions.select(needsReply)}
        >
          <MessageCircle size={24} />
          <span>
            <strong>Your team needs a little more information</strong>
            <small>{needsReply.title}</small>
          </span>
          <b>
            <span>View request</span> <ArrowRight size={18} />
          </b>
        </button>
      )}
      {ending.map((p) => (
        <button
          className="cp-attention"
          key={p.id}
          onClick={() => setPolicy(p)}
        >
          <TriangleAlert size={24} />
          <span>
            <strong>{p.line}</strong>
            <small>{noticeText(p)}</small>
          </span>
          <b>
            <span>View policy</span> <ArrowRight size={18} />
          </b>
        </button>
      ))}
      <div className="cp-quick-actions">
        <QuickAction
          icon={<FileBadge size={24} />}
          title={
            certificates.length ? "Get a certificate" : "Request a certificate"
          }
          text={
            certificates.length
              ? "Proof of insurance for someone new, ready to send."
              : "Proof of insurance for a project, vendor or lease."
          }
          onClick={() =>
            certificates.length
              ? setIssuing(true)
              : actions.create({ kind: "certificate" })
          }
        />
        <QuickAction
          icon={<Pencil size={24} />}
          title="Request a change"
          text="Update a vehicle, an address or your coverage."
          onClick={() => actions.create({ kind: "change" })}
        />
        {hasAuto ? (
          <QuickAction
            icon={<IdCard size={24} />}
            title="Get an ID card"
            text={
              cards.length
                ? "Download current cards for your vehicles."
                : "Ask your team for a current insurance ID card."
            }
            onClick={() =>
              cards.length
                ? setPicking(true)
                : actions.create({ kind: "id_card" })
            }
          />
        ) : (
          <QuickAction
            icon={<TriangleAlert size={24} />}
            title="Report a claim"
            text="Tell your team what happened and when."
            onClick={() => actions.create({ kind: "claim" })}
          />
        )}
      </div>
      <div className="cp-overview-columns">
        <div className="cp-stack">
          <section>
            <div className="cp-section-heading">
              <h2>Your coverage</h2>
              <button
                className="cp-text-button"
                onClick={() => actions.navigate("policies")}
              >
                All policies
                <ArrowRight size={16} />
              </button>
            </div>
            <PolicyRows policies={policies} select={setPolicy} />
          </section>
          <section>
            <div className="cp-section-heading">
              <h2>Recent requests</h2>
              <button
                className="cp-text-button"
                onClick={() => actions.navigate("requests")}
              >
                All requests
                <ArrowRight size={16} />
              </button>
            </div>
            <div className="cp-list">
              {data.requests.slice(0, 3).map((r) => (
                <RequestRow key={r.id} request={r} select={actions.select} />
              ))}
              {!data.requests.length && (
                <Empty title="Nothing open right now">
                  When you need something, your team is a request away.
                </Empty>
              )}
            </div>
          </section>
        </div>
        <aside className="cp-stack">
          <section className="cp-panel cp-agency-card">
            <h2>Your agency</h2>
            <div className="cp-person">
              {brand?.logo ? (
                <img src={brand.logo} width="40" height="40" alt="" />
              ) : (
                <span className="cp-avatar">{initials(agency)}</span>
              )}
              <div>
                <strong>{agency}</strong>
                <span>Your insurance team</span>
              </div>
            </div>
            {brand?.supportPhone && (
              <a href={`tel:${brand.supportPhone.replace(/[^+\d]/g, "")}`}>
                <Phone size={16} />
                {brand.supportPhone}
              </a>
            )}
            {brand?.supportEmail && (
              <a href={`mailto:${brand.supportEmail}`}>
                <Mail size={16} />
                {brand.supportEmail}
              </a>
            )}
            <button
              className="cp-button"
              onClick={() => actions.create({ kind: "message" })}
            >
              <MessageCircle size={17} />
              Send a message
            </button>
            {hasAuto && (
              <button
                className="cp-text-button"
                onClick={() => actions.create({ kind: "claim" })}
              >
                Report a claim
                <ArrowRight size={16} />
              </button>
            )}
          </section>
          {data.documents.length > 0 && (
            <section>
              <div className="cp-section-heading">
                <h2>Recent documents</h2>
                <button
                  className="cp-text-button"
                  onClick={() => actions.navigate("documents")}
                >
                  View all
                  <ArrowRight size={16} />
                </button>
              </div>
              <DocumentList documents={data.documents.slice(0, 3)} compact />
            </section>
          )}
        </aside>
      </div>
      {policy && (
        <PolicyDetail
          policy={policy}
          documents={data.documents.filter((d) => d.policyId === policy.id)}
          idCard={cards.find((offer) => offer.policyId === policy.id)}
          onClose={() => setPolicy(null)}
          create={actions.create}
        />
      )}
      {issuing && (
        <CertificateIssuer
          offers={certificates}
          onClose={() => setIssuing(false)}
          request={actions.create}
          issued={() =>
            void actions.changed(
              "Your certificate was issued. You can find it under Certificates.",
            )
          }
        />
      )}
      {picking && (
        <IdCardPicker offers={cards} onClose={() => setPicking(false)} />
      )}
    </>
  );
}
export function PoliciesPage({
  data,
  actions,
}: {
  data: PortalSnapshot;
  actions: PortalActions;
}) {
  const { create } = actions;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "current" | "past">("all");
  const [policy, setPolicy] = useState<PortalPolicy | null>(null);
  const groups = {
    all: data.policies,
    current: data.policies.filter(isCurrent),
    past: data.policies.filter((p) => !isCurrent(p)),
  };
  const labels = { all: "All", current: "Current", past: "Past" };
  const policies = groups[filter].filter((p) =>
    `${p.line} ${p.carrier} ${p.number}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="cp-toolbar">
        <div className="cp-tabs" role="group" aria-label="Policy status">
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {labels[key]}
              <span>{groups[key].length}</span>
            </button>
          ))}
        </div>
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Find a policy"
        />
      </div>
      <PolicyRows
        policies={policies}
        select={setPolicy}
        empty={
          data.policies.length
            ? {
                title: "No matching policies",
                body: "Try a different search or status.",
              }
            : undefined
        }
      />
      <p className="cp-bottom-action">
        Something new to protect?{" "}
        <button
          className="cp-text-button"
          onClick={() => create({ kind: "quote" })}
        >
          Ask about new coverage
          <ArrowRight size={16} />
        </button>
      </p>
      {policy && (
        <PolicyDetail
          policy={policy}
          documents={data.documents.filter((d) => d.policyId === policy.id)}
          idCard={readyIdCards(data).find(
            (offer) => offer.policyId === policy.id,
          )}
          onClose={() => setPolicy(null)}
          create={create}
        />
      )}
    </>
  );
}
export function ClientRequests({
  data,
  actions,
}: {
  data: PortalSnapshot;
  actions: PortalActions;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "open" | "completed">("all");
  const [limit, setLimit] = useState(20);
  const groups = {
    all: data.requests,
    open: data.requests.filter((r) => r.status !== "completed"),
    completed: data.requests.filter((r) => r.status === "completed"),
  };
  const labels = { all: "All", open: "Open", completed: "Completed" };
  // Anything waiting on the client comes first; the rest keep their order.
  const requests = groups[filter]
    .filter((r) =>
      `${r.title} ${kindLabels[r.kind]}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(b.status === "waiting") - Number(a.status === "waiting"),
    );
  return (
    <>
      <div className="cp-toolbar">
        <div className="cp-tabs" role="group" aria-label="Request status">
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key);
                setLimit(20);
              }}
            >
              {labels[key]}
              <span>{groups[key].length}</span>
            </button>
          ))}
        </div>
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Search requests"
        />
      </div>
      <div className="cp-list">
        {requests.slice(0, limit).map((r) => (
          <RequestRow key={r.id} request={r} select={actions.select} />
        ))}
        {!requests.length &&
          (data.requests.length ? (
            <Empty title="No matching requests">
              Try a different search or status.
            </Empty>
          ) : (
            <Empty title="No requests yet">
              Ask your team for a change, a certificate or an answer. You can
              follow it here.
            </Empty>
          ))}
      </div>
      {requests.length > limit && (
        <button
          className="cp-button cp-more"
          onClick={() => setLimit((x) => x + 20)}
        >
          Show more requests
        </button>
      )}
    </>
  );
}
export function AccountPage({
  data,
  create,
}: {
  data: PortalSnapshot;
  create: (input: NewRequest) => void;
}) {
  const account = data.accounts[0];
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="cp-account-layout">
      <section className="cp-panel">
        <h2>Account information</h2>
        <dl className="cp-contact-facts">
          {(
            [
              [Building2, "Name", account?.name],
              [Mail, "Email", account?.email],
              [Phone, "Phone", account?.phone],
              [MapPin, "Address", account?.address],
            ] as const
          ).map(([Icon, label, value]) => (
            <div key={label}>
              <Icon size={18} />
              <dt>{label}</dt>
              <dd>{value || "Not provided"}</dd>
            </div>
          ))}
        </dl>
        <button
          className="cp-button"
          onClick={() => create({ kind: "profile" })}
        >
          <Pencil size={16} />
          Request an update
        </button>
      </section>
      <div className="cp-stack">
        <section className="cp-panel">
          <h2>Your access</h2>
          <div className="cp-person">
            <span className="cp-avatar">
              {data.client?.name ? (
                initials(data.client.name)
              ) : (
                <UserRound size={20} />
              )}
            </span>
            <div>
              <strong>{data.client?.name}</strong>
              <span>{data.client?.email}</span>
            </div>
          </div>
          <p className="cp-muted">
            Your agency manages who can open this account. Ask them to add
            someone or to update your details.
          </p>
          <button
            className="cp-text-button"
            onClick={() => create({ kind: "message" })}
          >
            Contact your team
            <ArrowRight size={16} />
          </button>
        </section>
        <section className="cp-panel">
          <h2>Your data</h2>
          <p className="cp-muted">
            Download your account details, policies and conversations as one
            file. Files are downloaded one by one from Documents.
          </p>
          <button
            className="cp-button"
            disabled={exporting}
            onClick={() => {
              setExporting(true);
              setError("");
              void downloadAccount()
                .catch((error) => setError(error.message))
                .finally(() => setExporting(false));
            }}
          >
            <Download size={16} />
            {exporting ? "Preparing…" : "Download account data"}
          </button>
          {error && (
            <p className="cp-error" role="alert">
              {error}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
