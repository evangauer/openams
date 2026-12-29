"use client";
import { useState } from "react";
import {
  ArrowRight,
  Building2,
  Car,
  ChevronRight,
  FileBadge,
  FileText,
  Download,
  HardHat,
  IdCard,
  Mail,
  MapPin,
  MessageCircle,
  Pencil,
  Phone,
  Shield,
  UserRound,
} from "lucide-react";
import {
  date,
  money,
  initials,
  downloadAccount,
  downloadIdCards,
  type NewRequest,
  type PortalActions,
  type PortalSnapshot,
  type PortalPolicy,
} from "./api";
import { Drawer, Empty, SearchBox, Status } from "./primitives";
import type { PortalIdCardOffer } from "@openams/contracts";
import {
  CertificateIssuer,
  IdCardPicker,
  idCardFile,
  readyCertificates,
  readyIdCards,
} from "./self-service-client";

function PolicyIcon({ line }: { line: string }) {
  const Icon = /auto/i.test(line) ? Car : /comp/i.test(line) ? HardHat : Shield;
  return <Icon size={24} strokeWidth={1.6} />;
}
function PolicyRows({
  policies,
  select,
}: {
  policies: PortalPolicy[];
  select: (policy: PortalPolicy) => void;
}) {
  return (
    <div className="cp-list">
      {policies.length ? (
        policies.map((p) => (
          <button
            className="cp-policy-row"
            key={p.id}
            onClick={() => select(p)}
          >
            <span className="cp-policy-icon">
              <PolicyIcon line={p.line} />
            </span>
            <div className="cp-policy-name">
              <strong>{p.line}</strong>
              <span>{p.carrier}</span>
              <span className="cp-mobile-term">Term ends {date(p.expirationDate)}</span>
            </div>
            <div className="cp-policy-number">
              <span>{p.number}</span>
              <small>Policy number</small>
            </div>
            <Status status={p.status} />
            <div className="cp-policy-date">
              <small>Term ends</small>
              <span>{date(p.expirationDate)}</span>
            </div>
            <ChevronRight size={17} />
          </button>
        ))
      ) : (
        <Empty title="No policies to display">
          Your agency will share policy information here.
        </Empty>
      )}
    </div>
  );
}
function PolicyDetail({
  policy,
  idCard,
  onClose,
  create,
}: {
  policy: PortalPolicy;
  /** Present when the agency offers ID cards for this policy. */
  idCard?: PortalIdCardOffer;
  onClose: () => void;
  create: (input: NewRequest) => void;
}) {
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState("");
  return (
    <Drawer
      title={policy.line}
      description={`${policy.carrier} · ${policy.number}`}
      onClose={onClose}
    >
      <div className="cp-drawer-body">
        <div className="cp-policy-source">
          <Status status={policy.status} />
          <p>
            Status comes from agency records. Your carrier may have more recent information.
          </p>
          {policy.recordUpdatedAt && (
            <p>Agency record updated {date(policy.recordUpdatedAt)}</p>
          )}
          <button
            className="cp-text-button"
            onClick={() => {
              onClose();
              create({ kind: "message", policyId: policy.id, subject: "Please confirm my policy status" });
            }}
          >
            <MessageCircle size={16} />
            Ask about status
          </button>
        </div>
        <dl className="cp-facts">
          <div>
            <dt>Policy term</dt>
            <dd>
              {date(policy.effectiveDate)} — {date(policy.expirationDate)}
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
        <h3>Coverage details</h3>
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
            Refer to your policy documents for limits and deductibles.
          </p>
        )}
        <div className="cp-callout">
          Your policy documents govern coverage. A request alone does not change or bind coverage.
        </div>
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
          onClick={() => {
            onClose();
            create({ kind: "change", policyId: policy.id });
          }}
        >
          <Pencil size={16} />
          Request a change
        </button>
        <button
          className="cp-button"
          onClick={() => {
            onClose();
            create({ kind: "billing", policyId: policy.id });
          }}
        >
          Ask a billing question
        </button>
      </div>
    </Drawer>
  );
}
export function ClientOverview({
  data,
  actions,
}: {
  data: PortalSnapshot;
  actions: PortalActions;
}) {
  const [policy, setPolicy] = useState<PortalPolicy | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [picking, setPicking] = useState(false);
  const certificates = readyCertificates(data);
  const cards = readyIdCards(data);
  const needsReply = data.requests.find((r) => r.status === "waiting");
  const owner =
    data.members.find((m) => m.id === needsReply?.ownerId) ||
    data.members.find((m) => m.role === "manager") ||
    data.members[0];
  return (
    <>
      <div className="cp-overview">
        {needsReply && (
          <button
            className="cp-attention"
            onClick={() => actions.select(needsReply)}
          >
            <MessageCircle size={26} />
            <div>
              <strong>Your team needs a little more information</strong>
              <span>{needsReply.title}</span>
            </div>
            <span className="cp-attention-link">
              View request <ArrowRight size={18} />
            </span>
          </button>
        )}
        <div className="cp-quick-actions">
          <button
            onClick={() =>
              certificates.length
                ? setIssuing(true)
                : actions.create({ kind: "certificate" })
            }
          >
            <FileBadge size={26} />
            <div>
              <strong>
                {certificates.length
                  ? "Get a certificate"
                  : "Request a certificate"}
              </strong>
              <span>
                {certificates.length
                  ? "Proof of insurance for a new holder, ready in seconds."
                  : "Proof of insurance for a project, vendor, or lease."}
              </span>
            </div>
            <ArrowRight size={17} />
          </button>
          <button onClick={() => actions.create({ kind: "change" })}>
            <Pencil size={25} />
            <div>
              <strong>Request a change</strong>
              <span>Update a vehicle, address, or your coverage.</span>
            </div>
            <ArrowRight size={17} />
          </button>
          <button
            onClick={() =>
              cards.length
                ? setPicking(true)
                : actions.create({ kind: "id_card" })
            }
          >
            <IdCard size={26} />
            <div>
              <strong>Get an ID card</strong>
              <span>
                {cards.length
                  ? "Download current cards for your vehicles."
                  : "Ask your team for a current insurance ID card."}
              </span>
            </div>
            <ArrowRight size={17} />
          </button>
        </div>
        <div className="cp-overview-columns">
          <div>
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
            <PolicyRows
              policies={data.policies.slice(0, 3)}
              select={setPolicy}
            />
            <div className="cp-section-heading cp-space">
              <h2>Recent requests</h2>
              <button
                className="cp-text-button"
                onClick={() => actions.navigate("requests")}
              >
                View all
                <ArrowRight size={16} />
              </button>
            </div>
            <div className="cp-list">
              {data.requests.slice(0, 3).map((r) => (
                <button
                  className="cp-request-row"
                  key={r.id}
                  onClick={() => actions.select(r)}
                >
                  <FileText size={23} />
                  <div>
                    <strong>{r.title}</strong>
                    <span>Updated {date(r.updatedAt)}</span>
                  </div>
                  <Status status={r.status} />
                  <ChevronRight size={17} />
                </button>
              ))}
              {!data.requests.length && (
                <Empty title="A clear inbox">
                  When you need something, your team is a request away.
                </Empty>
              )}
            </div>
          </div>
          <aside className="cp-support">
            <section className="cp-panel">
              <h2>Your agency team</h2>
              <div className="cp-person">
                <span className="cp-avatar">
                  {initials(owner?.name || data.agencyName)}
                </span>
                <div>
                  <strong>{owner?.name || data.agencyName}</strong>
                  <span>Your account team</span>
                </div>
              </div>
              <button
                className="cp-button cp-full"
                onClick={() => actions.create({ kind: "message" })}
              >
                <MessageCircle size={18} />
                Send a message
              </button>
            </section>
            <section className="cp-document-callout">
              <FileText size={25} />
              <h3>Everything in one place</h3>
              <p>Find policy documents and files shared by your agency.</p>
              <button
                className="cp-button cp-full"
                onClick={() => actions.navigate("documents")}
              >
                View documents
                <ArrowRight size={16} />
              </button>
            </section>
            <button
              className="cp-claim-link"
              onClick={() => actions.create({ kind: "claim" })}
            >
              Need help with a claim?
              <ArrowRight size={15} />
            </button>
          </aside>
        </div>
      </div>
      {policy && (
        <PolicyDetail
          policy={policy}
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
              "Your certificate was issued and saved in Documents.",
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
  const [filter, setFilter] = useState("all");
  const [policy, setPolicy] = useState<PortalPolicy | null>(null);
  const policies = data.policies.filter(
    (p) =>
      `${p.line} ${p.carrier} ${p.number}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (filter === "all" || p.status === filter),
  );
  return (
    <>
      <div className="cp-toolbar">
        <div className="cp-tabs">
          {["all", "active", "expired"].map((x) => (
            <button
              key={x}
              aria-pressed={filter === x}
              onClick={() => setFilter(x)}
            >
              {x === "all"
                ? "All policies"
                : x.charAt(0).toUpperCase() + x.slice(1)}
            </button>
          ))}
        </div>
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Find a policy"
        />
      </div>
      <PolicyRows policies={policies} select={setPolicy} />
      <div className="cp-bottom-action">
        <p>Something new to protect?</p>
        <button
          className="cp-text-button"
          onClick={() => create({ kind: "quote" })}
        >
          Ask about new coverage
          <ArrowRight size={16} />
        </button>
      </div>
      {policy && (
        <PolicyDetail
          policy={policy}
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
        <div className="cp-section-heading">
          <h2>Account information</h2>
          <Building2 size={22} />
        </div>
        <h3 className="cp-account-name">{account?.name}</h3>
        <dl className="cp-contact-facts">
          <div>
            <Mail size={18} />
            <dt>Email</dt>
            <dd>{account?.email || "Not provided"}</dd>
          </div>
          <div>
            <Phone size={18} />
            <dt>Phone</dt>
            <dd>{account?.phone || "Not provided"}</dd>
          </div>
          <div>
            <MapPin size={18} />
            <dt>Address</dt>
            <dd>{account?.address || "Not provided"}</dd>
          </div>
        </dl>
        <button
          className="cp-button"
          onClick={() => create({ kind: "profile" })}
        >
          <Pencil size={16} />
          Request an account update
        </button>
        <p className="cp-help-text">
          Download a copy of your account details, policies, and conversations.
          Download document files individually from Documents.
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
          {exporting ? "Preparing export…" : "Download account data"}
        </button>
        {error && (
          <p className="cp-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <section className="cp-panel">
        <UserRound size={24} />
        <h2>Your portal access</h2>
        <div className="cp-person">
          <span className="cp-avatar">{initials(data.client?.name || "")}</span>
          <div>
            <strong>{data.client?.name}</strong>
            <span>{data.client?.email}</span>
          </div>
        </div>
        <p className="cp-muted">
          Your agency manages who can access this account. To add someone or
          update your contact information, send your team a request.
        </p>
        <button
          className="cp-text-button"
          onClick={() => create({ kind: "message" })}
        >
          Contact your team
          <ArrowRight size={16} />
        </button>
      </section>
    </div>
  );
}
