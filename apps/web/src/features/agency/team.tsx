"use client";
// Team management. Hosted agencies (AMS_AUTH_MODE=firebase) invite people, change roles
// and deactivate members through /api/identity. An invitation is emailed when the
// deployment sends mail; otherwise the inviter is shown its link once, to send
// themselves. Local evaluation has fixed test identities instead.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  KeyRound,
  ClipboardCopy,
  Plus,
  RefreshCw,
  ShieldCheck,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import type { AmsMember } from "@openams/contracts";
import { AgencyRequestError, type AgencySession } from "./model";
import {
  canAssignRole,
  identityRequest,
  IDENTITY_ROLES,
  type IdentityInvitation,
  type IdentityRole,
} from "./identity-model";
import { PageHeader } from "./page-header";
import { unconfirmed } from "./record-rows";
import { ROLE_GUIDE } from "./roles";
import { invitationLink, invitationMessage } from "./team-suggestions-model";
import "./team-suggestions.css";

const initials = (name: string) =>
  name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

type InvitationResult = { invitation: IdentityInvitation; emailed?: boolean; token?: string };
type ManualInvitation = { invite: IdentityInvitation; link: string; copied?: boolean };
type TeamSession = Pick<AgencySession, "actor" | "members" | "workspaceName">;
// Only managers receive authenticator details, when available.
type TeamMember = AmsMember & { secondFactor?: boolean };
type UpdateMembers = (update: (rows: AmsMember[]) => AmsMember[]) => void;

/** Standalone controls for a workspace without the agency's Team page. */
export function TeamManagement({ session }: { session: TeamSession }) {
  const [members, setMembers] = useState(session.members);
  return <TeamControls session={{ ...session, members }} updateMembers={setMembers} />;
}

function TeamControls({
  session,
  updateMembers,
}: {
  session: TeamSession;
  updateMembers: UpdateMembers;
}) {
  const { members } = session;
  const [factors, setFactors] = useState(() => new Map<string, boolean | undefined>());
  const actorRole = session.actor.role;
  const manager = actorRole === "admin" || actorRole === "manager";
  const [invitations, setInvitations] = useState<IdentityInvitation[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<IdentityRole>("member");
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState<string>();
  const [actionError, setActionError] = useState("");
  const [loadError, setLoadError] = useState("");
  const error = actionError || loadError;
  const [notice, setNotice] = useState("");
  const [noticeMember, setNoticeMember] = useState<AmsMember>();
  // Only the hash is stored on the server. Keep each unemailed link in memory until
  // the inviter is done with it or that invitation changes.
  const [fresh, setFresh] = useState<ManualInvitation[]>([]);
  const loading = useRef<AbortController | null>(null);
  const load = useCallback(async (memberChanged = false) => {
    // A save can finish before the initial read. Only the latest read may update either list.
    loading.current?.abort();
    const controller = new AbortController();
    loading.current = controller;
    const { signal } = controller;
    // Update each list as it arrives, even if the other request fails.
    setLoadError("");
    const failed = (failure: unknown) => {
      if (!signal.aborted) setLoadError(failure instanceof Error ? failure.message : "The request failed.");
    };
    const readMembers = () => identityRequest<{ members: TeamMember[] }>("members", undefined, signal).then(({ members }) => {
      if (signal.aborted) return;
      // Only Team needs authenticator details. All pages use the same roster.
      setFactors(new Map(members.map((row) => [row.id, row.secondFactor])));
      const rows = members.map(({ secondFactor, ...member }) => member);
      updateMembers(() => rows);
    }, failed);
    if (!manager) return readMembers();
    const invites = identityRequest<{ invitations: IdentityInvitation[] }>("invitations", undefined, signal).then(({ invitations }) => {
      if (signal.aborted) return;
      setInvitations(invitations);
      // A resend keeps the ID but changes createdAt and the secret. The capped list
      // can omit a valid invitation, so only discard links the server has superseded.
      const current = new Map(invitations.map((item) => [item.id, item]));
      setFresh((links) => links.flatMap((item) => {
        const row = current.get(item.invite.id);
        if (!row) return [item];
        if (row.status !== "pending" || row.createdAt !== item.invite.createdAt) return [];
        // The same link can have a shorter lifetime. Offer the updated message to copy.
        return row.expiresAt === item.invite.expiresAt ? [item] : [{ invite: row, link: item.link }];
      }));
    }, failed);
    // A member change already updated the roster from the save response.
    // Reconcile it last in case another manager changed it in the meantime.
    if (memberChanged) {
      await invites;
      if (!signal.aborted) await readMembers();
    } else await Promise.all([readMembers(), invites]);
  }, [manager, updateMembers]);
  useEffect(() => {
    void load();
    return () => loading.current?.abort();
  }, [load]);
  async function run(action: () => Promise<string | void>, memberChanged = false) {
    setBusy(true);
    setActionError("");
    setNotice("");
    setNoticeMember(undefined);
    try {
      const done = await action();
      if (done) setNotice(done);
      if (!loading.current?.signal.aborted) await load(memberChanged);
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  }
  async function changeMember(path: string, body: { role?: IdentityRole } = {}) {
    const result = await identityRequest<{ member: AmsMember; sessionsRevoked?: boolean }>(path, body);
    // A confirmed save is usable even when the next list request fails.
    if (loading.current?.signal.aborted) return result;
    setNoticeMember(result.member);
    updateMembers((rows) => rows.map((row) => row.id === result.member.id ? result.member : row));
    return result;
  }
  function dismiss(id: string) {
    setFresh((links) => links.filter(({ invite }) => invite.id !== id));
  }
  function removeInvitation(id: string) {
    dismiss(id);
    setInvitations((rows) => rows.filter((row) => row.id !== id));
  }
  function changeInvitation(invite: IdentityInvitation, action: "resend" | "revoke") {
    return run(async () => {
      const { id } = invite;
      // The earlier link can stop working before the server finishes sending mail.
      setChanging(id);
      try {
        const result = await identityRequest<InvitationResult>(`invitations/${id}/${action}`, {});
        if (action === "resend") return issued(result, "resent");
        removeInvitation(id);
        return `The invitation for ${invite.email} was revoked.`;
      } catch (failure) {
        if (unconfirmed(failure)) {
          dismiss(id);
          if (!loading.current?.signal.aborted) await load();
          throw new Error(`The invitation change for ${invite.email} could not be confirmed. Don't use the earlier link. Check the invitation before trying again.`);
        }
        if (failure instanceof AgencyRequestError && (failure.code === "invitation_not_pending" || failure.code === "not_found"))
          removeInvitation(id);
        throw failure;
      } finally {
        setChanging(undefined);
      }
    });
  }
  /** What to say after an invitation is created or resent, and the link if none was emailed. */
  function issued(result: InvitationResult, verb: "created" | "resent") {
    const { invitation, token } = result;
    const { id, email: address } = invitation;
    if (result.emailed === true) {
      dismiss(id);
      return verb === "created"
        ? `Invitation emailed to ${address}. They join from the link in that email.`
        : `A new invitation link was emailed to ${address}. The earlier link no longer works.`;
    }
    if (!token) {
      dismiss(id);
      return `No email was sent to ${address}. Use Resend to request a new link.`;
    }
    const link = invitationLink(window.location.origin, id, token);
    setFresh((links) => [
      { invite: invitation, link },
      ...links.filter(({ invite }) => invite.id !== id),
    ]);
  }
  async function copy({ invite, link }: ManualInvitation) {
    try {
      await navigator.clipboard.writeText(invitationMessage(invite, session.workspaceName, link));
      // A refresh may have replaced the message while the clipboard was busy.
      setFresh((links) => links.map((item) => item.invite === invite ? { ...item, copied: true } : item));
    } catch {
      setActionError("Your browser did not allow copying. Select and copy the link by hand.");
    }
  }
  const canManage = (member: AmsMember) =>
    manager &&
    member.id !== session.actor.userId &&
    (member.role !== "admin" || actorRole === "admin");
  // Someone may join between the two reads. Existing members cannot be invited again.
  const joined = new Set(members.map((member) => member.email.toLowerCase()));
  const waiting = (invite: IdentityInvitation) => invite.status === "pending" && !joined.has(invite.email.toLowerCase());
  const pending = manager ? invitations.filter(waiting) : [];
  const confirmed = !noticeMember || members.some((row) =>
    row.id === noticeMember.id && row.active === noticeMember.active && row.role === noticeMember.role,
  );
  return (
    <div className="agency-team-manage">
      {manager && (
        <form
          className="agency-team-invite"
          onSubmit={(event) => {
            event.preventDefault();
            const address = email.trim().toLowerCase();
            void run(async () => {
              const result = await identityRequest<InvitationResult>("invitations", { email: address, role });
              // The next address may already be there.
              setEmail((now) => (now === email ? "" : now));
              return issued(result, "created");
            });
          }}
        >
          <label className="agency-field">
            <span>Invite by email</span>
            <input
              type="email"
              required
              maxLength={254}
              value={email}
              placeholder="teammate@example.test"
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label className="agency-field">
            <span>Role</span>
            <select
              value={role}
              onChange={(event) => setRole(event.target.value as IdentityRole)}
            >
              {IDENTITY_ROLES.filter((option) =>
                canAssignRole(actorRole, option),
              ).map((option) => (
                <option key={option} value={option}>
                  {ROLE_GUIDE[option].label}
                </option>
              ))}
            </select>
          </label>
          <button className="agency-button primary" disabled={busy}>
            <Plus size={15} />
            Add invitation
          </button>
          <p className="agency-team-role-hint">
            <ShieldCheck size={14} aria-hidden="true" />
            {ROLE_GUIDE[role].summary}
          </p>
        </form>
      )}
      {manager && fresh.filter(({ invite }) => invite.id !== changing && waiting(invite)).map((item) => (
        <section
          key={item.invite.id}
          className="agency-team-link"
          aria-label={`Invitation for ${item.invite.email}`}
          aria-live="polite"
        >
          <h3 className="agency-team-subhead">Invitation link for {item.invite.email}</h3>
          <p>
            No email was sent to {item.invite.email}. Use “Copy invitation” before choosing
            Done or leaving Team. Send it only to that address. The link works only
            when they sign in with it.
          </p>
          <input readOnly value={item.link} aria-label="Invitation link" onFocus={(event) => event.target.select()} />
          <div>
            <button className="agency-button" onClick={() => void copy(item)}>
              {item.copied ? <Check size={15} /> : <ClipboardCopy size={15} />}
              {item.copied ? "Copied" : "Copy invitation"}
            </button>
            <button className="agency-button quiet" onClick={() => dismiss(item.invite.id)}>
              Done
            </button>
          </div>
        </section>
      ))}
      {pending.length > 0 && (
        <section>
          <h3 className="agency-team-subhead">
            Waiting to join <em>{pending.length}</em>
          </h3>
          <div className="agency-team-list agency-team-invitations">
            {pending.map((invite) => (
              <div key={invite.id}>
                <span className="agency-avatar" data-pending>
                  {initials(invite.email)}
                </span>
                <span>
                  <strong>{invite.email}</strong>
                  <small>
                    Invited as {ROLE_GUIDE[invite.role].label.toLowerCase()} ·
                    waiting until{" "}
                    {new Date(invite.expiresAt).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    })}
                  </small>
                </span>
                {canAssignRole(actorRole, invite.role) && (
                  <button
                    className="agency-button quiet"
                    disabled={busy}
                    onClick={() => void changeInvitation(invite, "resend")}
                  >
                    <RefreshCw size={15} />
                    Resend
                  </button>
                )}
                {canAssignRole(actorRole, invite.role) && (
                  <button
                    className="agency-button quiet"
                    disabled={busy}
                    onClick={() => void changeInvitation(invite, "revoke")}
                  >
                    <X size={15} />
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <section>
        <h3 className="agency-team-subhead">
          Members <em>{members.filter((member) => member.active).length}</em>
        </h3>
        <div className="agency-team-list">
          {members.map((member) => (
            <div key={member.id} data-inactive={!member.active || undefined}>
              <span className="agency-avatar">{initials(member.name)}</span>
              <span>
                <strong>
                  {member.name}
                  {member.id === session.actor.userId && (
                    <span className="agency-team-you">That’s you</span>
                  )}
                </strong>
                <small>
                  {member.email}
                  {member.assignmentStatus === "removed" ? " · Assignment removed"
                    : member.assignmentStatus === "unavailable" ? " · Office access unverified"
                    : member.active ? "" : " · Deactivated"}
                  {factors.get(member.id) === true && " · Two-step sign-in on"}
                  {factors.get(member.id) === false && " · No authenticator yet"}
                </small>
              </span>
              {!member.assignmentStatus && canManage(member) ? (
                <>
                  <select
                    aria-label={`Role for ${member.name}`}
                    value={member.role}
                    disabled={busy || !member.active}
                    onChange={(event) => {
                      // Read now: until the team is loaded again, the menu goes back to the old role.
                      const next = event.target.value as IdentityRole;
                      void run(async () => {
                        await changeMember(`members/${member.id}/role`, { role: next });
                        return `${member.name} is now ${ROLE_GUIDE[next].label.toLowerCase()}.`;
                      }, true);
                    }}
                  >
                    {IDENTITY_ROLES.filter(
                      (option) =>
                        option === member.role || canAssignRole(actorRole, option),
                    ).map((option) => (
                      <option key={option} value={option}>
                        {ROLE_GUIDE[option].label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="agency-button quiet"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const result = await changeMember(
                          `members/${member.id}/${member.active ? "deactivate" : "reactivate"}`,
                        );
                        if (!member.active)
                          return `${member.name} can open this agency again.`;
                        return result.sessionsRevoked
                          ? `${member.name} can no longer open this agency, and their sessions were signed out.`
                          : `${member.name} can no longer open this agency. Signing out their other sessions could not be confirmed; their access is still refused on every request.`;
                      }, true)
                    }
                  >
                    {member.active ? <UserMinus size={15} /> : <UserPlus size={15} />}
                    {member.active ? "Deactivate" : "Reactivate"}
                  </button>
                  {actorRole === "admin" && factors.get(member.id) && (
                    <button
                      className="agency-button quiet"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`Reset ${member.name}'s authenticator? They'll be signed out and set up a new one at their next sign-in.`)) return;
                        void run(async () => {
                          const result = await identityRequest<{ sessionsRevoked?: boolean }>(`members/${member.id}/reset-mfa`, {});
                          return result.sessionsRevoked
                            ? `${member.name}'s authenticator was reset and their sessions were signed out. They'll set up a new one at their next sign-in.`
                            : `${member.name}'s authenticator was reset. Signing out their sessions could not be confirmed.`;
                        });
                      }}
                    >
                      <KeyRound size={15} />
                      Reset authenticator
                    </button>
                  )}
                </>
              ) : (
                <span className="agency-team-role">{ROLE_GUIDE[member.role].label}</span>
              )}
            </div>
          ))}
        </div>
      </section>
      {notice && confirmed && (
        <p className="agency-team-notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="agency-team-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Local evaluation: fixed test identities, one per role, on this computer only. */
function LocalTeam({
  session,
  signIn,
}: {
  session: AgencySession;
  signIn: (role: string) => Promise<void>;
}) {
  return (
    <div className="agency-team-manage">
      <p className="agency-setup-notice">
        This local workspace has one test identity per role, so you can see the
        agency the way each person would. Invitations need hosted sign-in
        (<code>AMS_AUTH_MODE=firebase</code>); see docs/hosted-identity.md.
      </p>
      <div className="agency-team-list">
        {session.members.map((member) => (
          <div key={member.id}>
            <span className="agency-avatar">{initials(member.name)}</span>
            <span>
              <strong>
                {member.name}
                {member.id === session.actor.userId && (
                  <span className="agency-team-you">That’s you</span>
                )}
              </strong>
              <small>{member.email}</small>
            </span>
            <span className="agency-team-role">{ROLE_GUIDE[member.role].label}</span>
            {member.id !== session.actor.userId && (
              <button
                className="agency-button quiet"
                onClick={() => void signIn(member.role)}
              >
                See it as {ROLE_GUIDE[member.role].label.toLowerCase()}
                <ArrowRight size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function TeamPage({
  session,
  local,
  hosted,
  updateMembers,
  signIn,
}: {
  session: AgencySession;
  local: boolean;
  hosted: boolean;
  updateMembers: UpdateMembers;
  signIn: (role: string) => Promise<void>;
}) {
  const { members } = session;
  const active = members.filter((member) => member.active);
  const manager = ["admin", "manager"].includes(session.actor.role);
  return (
    <div className="agency-team-page">
      <PageHeader
        eyebrow="TEAM"
        title="The people who work this book."
        description={
          manager && hosted
            ? "Invite teammates, choose what each person can do, and remove access when someone leaves."
            : "Who works in this agency and what each role can do."
        }
      />
      <div className="agency-team-stats">
        <div>
          <strong>{active.length}</strong>
          <span>active {active.length === 1 ? "member" : "members"}</span>
        </div>
        <div>
          <strong>{active.filter((member) => ["admin", "manager"].includes(member.role)).length}</strong>
          <span>can manage the team</span>
        </div>
        <div>
          <strong>{members.length - active.length}</strong>
          <span>deactivated</span>
        </div>
      </div>
      <div className="agency-team-layout">
        <section className="agency-panel agency-team-panel">
          <h2>{manager && hosted ? "Invite and manage" : "Your team"}</h2>
          {hosted ? (
            <TeamControls session={session} updateMembers={updateMembers} />
          ) : local ? (
            <LocalTeam session={session} signIn={signIn} />
          ) : (
            <p className="agency-setup-notice">
              Team membership is managed by your agency administrator.
            </p>
          )}
          {hosted && !manager && (
            <p className="agency-setup-notice">
              Your agency administrator or a manager invites people and changes
              roles.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
