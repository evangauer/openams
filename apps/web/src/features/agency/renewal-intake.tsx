"use client";

import { useEffect, useState } from "react";
import {
  AmsId,
  amsCanWrite,
  amsPolicyStatusAt,
  isRenewalClosed,
  isRenewalOf,
  type PortalRequest,
  type PortalStaffPage,
  type RenewalIntakeLink,
  type RenewalIntakeSource,
} from "@openams/contracts";
import { useAccountCommand } from "./account-command";
import { canonicalAccountId, sameAccount } from "./account-identity-model";
import {
  dateLabel,
  findAccount,
  request,
  today,
  type AmsRecord,
} from "./model";
import { AccountHistory, useHistoryRecord } from "./history";
import type { OpportunityProps } from "./opportunities";
import { marketingPath, type Policy, type Renewal } from "./renewal-model";
import "./renewal-marketing.css";

type Props = OpportunityProps & { kind: string; id: string };
type Evidence = {
  source: RenewalIntakeSource;
  accountId: string;
  policyId: string | null;
  ownerId?: string | null;
  messageId?: string;
  title: string;
  body: string;
  at: string;
  files: string[];
};

function usePortalConversation(id?: string) {
  const [result, setResult] = useState<PortalRequest | null>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!id) return;
    const abort = new AbortController();
    setResult(undefined);
    request<PortalStaffPage>(
      "portal/sections/inbox?requestId=" + encodeURIComponent(id),
      { signal: abort.signal },
    )
      .then((page) => {
        if (!abort.signal.aborted)
          setResult(page.requests.find((r) => r.id === id) ?? null);
      })
      .catch(() => {
        if (!abort.signal.aborted) setResult(null);
      });
    return () => abort.abort();
  }, [id, retry]);
  return {
    conversation:
      id && result?.id === id ? result : result === null ? null : undefined,
    retry: () => setRetry((n) => n + 1),
  };
}

export function RenewalIntake(props: Props) {
  const { kind, id, session, book, navigate } = props;
  const writable = session.writableKinds.includes("renewals");
  const portal =
    kind === "portal" &&
    AmsId.safeParse(id).success &&
    session.portalEnabled &&
    writable;
  const { conversation, retry } = usePortalConversation(
    portal ? id : undefined,
  );
  const mail = useHistoryRecord(
    book,
    "correspondence",
    kind === "mail" && writable ? id : null,
  );
  if (portal && conversation === undefined)
    return <p role="status">Opening client request…</p>;
  if (mail === undefined) return <p role="status">Opening filed email…</p>;
  const latest = conversation?.messages.findLast(
    (m) => m.audience === "client",
  );
  const evidence: Evidence | undefined = mail
    ? {
        source: { kind: "mail", id, version: mail.version },
        accountId: mail.data.accountId,
        policyId: mail.data.policyId,
        title: mail.data.subject,
        body: mail.data.body,
        at: mail.data.messageAt || mail.createdAt,
        files: mail.data.documentIds,
      }
    : conversation && latest
      ? {
          source: { kind: "portal", id, version: conversation.version },
          accountId: conversation.accountId,
          policyId: conversation.policyId,
          ownerId: conversation.ownerId,
          title: conversation.title,
          body: latest.body,
          messageId: latest.id,
          at: latest.at,
          files: conversation.messages
            .filter((m) => m.audience === "client")
            .flatMap((m) => m.attachments?.map((a) => a.id) ?? []),
        }
      : undefined;
  const account =
    evidence && findAccount(book, canonicalAccountId(book, evidence.accountId));
  if (!evidence || !account || account.archivedAt)
    return (
      <div className="op-empty">
        <p role="alert">This source is unavailable for renewal review.</p>
        {portal && (
          <button className="agency-button" onClick={retry}>
            Try again
          </button>
        )}
        <button className="agency-button" onClick={() => navigate("renewals")}>
          All renewals
        </button>
      </div>
    );
  return (
    <AccountHistory accountId={account.id}>
      <RouteSource
        {...props}
        evidence={evidence}
        account={account}
        key={evidence.source.version}
      />
    </AccountHistory>
  );
}

function RouteSource({
  book,
  session,
  open,
  saved,
  navigate,
  evidence,
  account,
}: Props & {
  evidence: Evidence;
  account: AmsRecord<"accounts">;
}) {
  const day = today(session.timeZone);
  const { source } = evidence;
  const policies = ((book.policies ?? []) as Policy[]).filter(
    (p) =>
      !p.archivedAt &&
      p.data.status !== "draft" &&
      sameAccount(book, p.data.accountId, account.id) &&
      (!evidence.policyId || p.id === evidence.policyId),
  );
  const renewals = ((book.renewals ?? []) as Renewal[]).filter(
    (r) => !r.archivedAt && sameAccount(book, r.data.accountId, account.id),
  );
  const links = renewals.flatMap(
    (r) =>
      r.data.premiumReview?.intake?.filter(
        (i) => i.source.kind === source.kind && i.source.id === source.id,
      ) ?? [],
  );
  const [term, setTerm] = useState(
    evidence.policyId ?? (links.length === 1 ? links[0].policyId : ""),
  );
  const policy = policies.find((p) => p.id === term);
  const cases = renewals.filter((r) => r.data.policyIds.includes(term));
  const linked = cases.find((r) =>
    r.data.premiumReview?.intake?.some(
      (i) =>
        i.policyId === term &&
        i.source.kind === source.kind &&
        i.source.id === source.id,
    ),
  );
  const prior = links.find((i) => i.policyId === term);
  const current =
    !!linked && !!prior && prior.clientMessageId === evidence.messageId;
  const available = cases.filter((r) => !isRenewalClosed(r.data.stage));
  const [caseId, setCase] = useState("");
  const renewal =
    linked ??
    (available.length === 1
      ? available[0]
      : available.find((r) => r.id === caseId));
  const closed = !!renewal && isRenewalClosed(renewal.data.stage);
  const canStart =
    policy &&
    !cases.some((r) => isRenewalOf(r, policy)) &&
    policy.data.status === "active" &&
    ["active", "scheduled"].includes(amsPolicyStatusAt(policy.data, day));
  const members = session.members.filter(
    (m) => m.active && amsCanWrite(m.role, "renewals"),
  );
  const owner = [
    renewal?.data.ownerId,
    evidence.ownerId,
    account.data.serviceOwnerId,
    policy?.data.producerId,
    session.defaultOwnerId,
  ].find((id) => members.some((m) => m.id === id));
  const mutation = useAccountCommand((records) => {
    saved(records);
    // Policies leave their other renewals first.
    const result = records.findLast((r) => r.kind === "renewals");
    if (result) navigate(marketingPath(result.id, term));
  });
  const locked = mutation.busy || mutation.uncertain;
  return (
    <section className="op-pipeline rm" aria-label="Renewal intake">
      <header className="agency-page-header">
        <div>
          <h1>Route to renewal</h1>
          <p>
            {account.data.name} ·{" "}
            {source.kind === "mail" ? "Filed email" : "Client portal"}
          </p>
        </div>
        <button className="agency-button" onClick={() => open(account)}>
          Open account
        </button>
      </header>
      <div className="rm-layout rm-intake">
        <section className="rm-panel">
          <h2>{evidence.title}</h2>
          <small>
            {dateLabel(evidence.at)} ·{" "}
            {source.kind === "mail"
              ? "Filed message"
              : "Latest client message · Revision " + source.version}
          </small>
          <p className="rm-notes">
            {evidence.body || "See the original file."}
          </p>
          {Array.from(new Set(evidence.files)).map((id) => {
            const doc = book.documents?.find(
              (f) => f.id === id && !f.archivedAt,
            ) as AmsRecord<"documents"> | undefined;
            return doc && sameAccount(book, doc.data.accountId, account.id) ? (
              <button key={id} className="op-link" onClick={() => open(doc)}>
                {doc.data.name} · Revision {doc.revision}
              </button>
            ) : (
              <p key={id}>File unavailable. Refresh agency records.</p>
            );
          })}
          {source.kind === "portal" && (
            <button
              className="op-link"
              onClick={() => navigate("portal/inbox/" + source.id)}
            >
              Open full conversation
            </button>
          )}
        </section>
        <form
          className="rm-panel"
          onSubmit={(e) => {
            e.preventDefault();
            const target = renewal ?? (canStart ? policy : undefined);
            if (!target || !policy || closed || current || locked) return;
            const form = new FormData(e.currentTarget);
            const read = (name: string) => String(form.get(name) || "").trim();
            void mutation.run(() => ({
              id: crypto.randomUUID(),
              kind: target.kind,
              action: "renewal.review",
              recordId: target.id,
              expectedVersion: target.version,
              reason: read("reason"),
              data: {
                type: "intake",
                source,
                policyId: policy.id,
                policyVersion: policy.version,
                ownerId: read("ownerId"),
                dueDate: read("dueDate"),
                nextAction: read("nextAction"),
              },
            }));
          }}
        >
          <h2>Review assignment</h2>
          <fieldset className="rm-stack" disabled={locked}>
            <label className="agency-field">
              <span>Expiring policy</span>
              <select
                required
                value={term}
                onChange={(e) => {
                  setTerm(e.target.value);
                  setCase("");
                }}
              >
                <option value="">Choose a policy</option>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.data.number} · {p.data.line} ·{" "}
                    {dateLabel(p.data.expirationDate)}
                  </option>
                ))}
              </select>
            </label>
            {!policies.length && (
              <p>No eligible policy is available on this account.</p>
            )}
            {policy && (
              <div>
                <small>
                  {policy.data.carrier} · Expires{" "}
                  {dateLabel(policy.data.expirationDate)}
                </small>
                <button
                  type="button"
                  className="op-link"
                  onClick={() => open(policy)}
                >
                  Policy history · Revision {policy.revision}
                </button>
              </div>
            )}
            {policy && !linked && available.length > 1 && (
              <label className="agency-field">
                <span>Open renewal</span>
                <select
                  value={caseId}
                  onChange={(e) => setCase(e.target.value)}
                  required
                >
                  <option value="">Choose a case</option>
                  {available.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.data.title} · {dateLabel(r.data.expirationDate)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {renewal && (
              <button
                type="button"
                className="op-link"
                onClick={() => navigate(marketingPath(renewal.id, term))}
              >
                Open renewal · {renewal.data.title}
              </button>
            )}
            {current || closed ? (
              <p>
                {closed
                  ? "This renewal is closed."
                  : "Already linked. The existing assignment and decision are unchanged."}
              </p>
            ) : policy && !available.length && !canStart ? (
              <p>No open renewal. Check this term in Renewals.</p>
            ) : (
              (renewal || canStart) && (
                <div className="rm-stack" key={renewal?.id ?? term}>
                  <p>
                    {canStart
                      ? "Start a renewal review for this policy."
                      : linked
                        ? "A newer client reply is ready to review."
                        : "Add this source to the existing case."}{" "}
                    One shared follow-up tracks the work.
                  </p>
                  <label className="agency-field">
                    <span>Renewal owner</span>
                    <select name="ownerId" required defaultValue={owner || ""}>
                      <option value="">Choose a teammate</option>
                      {members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="agency-field">
                    <span>Follow-up due</span>
                    <input
                      type="date"
                      required
                      min={canStart ? day : undefined}
                      name="dueDate"
                      defaultValue={renewal?.data.followUpDate || day}
                    />
                  </label>
                  <label className="agency-field">
                    <span>Next action</span>
                    <input
                      required
                      name="nextAction"
                      maxLength={500}
                      defaultValue={renewal?.data.nextAction || ""}
                    />
                  </label>
                  <label className="agency-field">
                    <span>Internal handoff note</span>
                    <textarea required name="reason" maxLength={500} rows={3} />
                  </label>
                  <small>
                    No message will be sent.{" "}
                    {source.kind === "mail"
                      ? "The original email stays on the account."
                      : "The request stays in the portal inbox."}
                  </small>
                  <button className="agency-button primary" type="submit">
                    {mutation.busy
                      ? "Saving…"
                      : canStart
                        ? "Start renewal & link"
                        : "Link to renewal"}
                  </button>
                </div>
              )
            )}
          </fieldset>
          {mutation.error && (
            <p role="alert" className="op-error">
              {mutation.error}
            </p>
          )}
          {mutation.uncertain && (
            <button
              className="agency-button"
              type="button"
              disabled={mutation.busy}
              onClick={() => void mutation.retry()}
            >
              Retry same save
            </button>
          )}
        </form>
      </div>
    </section>
  );
}

export function LinkedRequest({
  link,
  navigate,
  closed,
  files,
  open,
}: {
  files: AmsRecord<"documents">[];
  open: OpportunityProps["open"];
  link: RenewalIntakeLink;
  navigate: (path: string) => void;
  closed: boolean;
}) {
  const { conversation, retry } = usePortalConversation(link.source.id);
  if (conversation === undefined) return <p>Checking portal request…</p>;
  if (!conversation)
    return (
      <p role="alert">
        Request unavailable.{" "}
        <button className="op-link" onClick={retry}>
          Retry
        </button>
      </p>
    );
  const latest = conversation.messages.findLast((m) => m.audience === "client");
  const attachments = new Set(
    conversation.messages
      .filter((m) => m.audience === "client")
      .flatMap((m) => m.attachments?.map((a) => a.id) ?? []),
  );
  const changed = latest && latest.id !== link.clientMessageId;
  return (
    <div className="rm-review">
      <div className="rm-flex">
        <button
          className="op-link"
          onClick={() => navigate("portal/inbox/" + conversation.id)}
        >
          {conversation.title}
        </button>
        <small>Portal · Revision {conversation.version}</small>
      </div>
      {latest && (
        <p className="rm-notes">
          {dateLabel(latest.at)} · {latest.author} · {latest.body}
        </p>
      )}
      {files
        .filter((f) => attachments.has(f.id))
        .map((f) => (
          <button className="op-link" key={f.id} onClick={() => open(f)}>
            {f.data.name} · Revision {f.revision}
          </button>
        ))}
      {changed && (
        <p className="rm-warning">
          New client reply since revision {link.source.version}.{" "}
          {!closed && (
            <button
              className="op-link"
              onClick={() =>
                navigate("renewals/intake/portal/" + conversation.id)
              }
            >
              Review and link reply
            </button>
          )}
        </p>
      )}
    </div>
  );
}
