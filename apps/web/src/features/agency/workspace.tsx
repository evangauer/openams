"use client";

import type { PreviewApp } from "@/lib/server/preview-pages";
import type { ConnectedApp } from "@/lib/connected-apps";
import dynamic from "next/dynamic";
import {
  amsCanRead,
  commissionRemaining,
  invoiceDue,
  isRenewalClosed,
  listedItems,
  paymentTrust,
} from "@openams/contracts";
import { exportRows } from "./csv-export";
import { canViewRenewalReport, termsWithoutCase } from "./renewal-report-model";
import { planPath } from "./renewal-steps";
import { RenewalDashboard, useRenewalList } from "./renewal-dashboard";
import { followingTerms, isFollowed, marketingPath } from "./renewal-model";
import { MyServiceReviews } from "./servicing-queue";
import { servicingPath } from "./servicing-model";
import { MyBindingReviews, Opportunities } from "./opportunities";
import { MyMarketFollowUps } from "./market-queue";
import { shareOf } from "./producer-model";
import { DetailValue, detailLabel, RecordRevisions } from "./record-revisions";
import { AgencyAvatar } from "./agency-switcher";
import { ConnectedAppPage } from "./connected-app-page";
import { AppPreview, FeaturePreview, OpenAmsPreview, ToolPreview } from "./feature-preview";
import { OPENAMS_PREVIEW } from "./tool-previews";
import { inkOn } from "@/features/forms/form-color";
import { TOOL_PREVIEWS, type PreviewTool } from "./tool-previews";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  BriefcaseBusiness,
  Building2,
  Check,
  CheckCheck,
  ChevronRight,
  ClipboardList,
  ClipboardPen,
  CirclePlay,
  DoorOpen,
  Compass,
  FileCheck2,
  FolderOpen,
  History,
  Home,
  Inbox,
  NotebookText,
  Landmark,
  Layers3,
  Loader2,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Lightbulb,
  Users,
  UsersRound,
  X,
  RotateCcw,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useKeptFocus } from "@/components/ui/focus";
import { useKeyboardSpace } from "@/components/ui/keyboard";
import { pageStays, undoMove, visit } from "@/components/ui/back";
import {
  amsBasisPoints,
  amsPolicyStatusAt,
  type AmsAudit,
  type AmsPage,
} from "@openams/contracts";
import { CertificateBuilder } from "./certificate-builder";
import type { Certificate, CertificateStart } from "./certificate-model";
import { CertificateTemplates } from "./certificate-templates";
import { CertificateServicing } from "./certificates";
import { PolicyHistory, PolicyRenewal } from "./policy-history";
import { interestRequest } from "./contents-model";
import { ContentsView } from "./policy-contents";
import { StatementImport } from "./statements";
import { StatementReview } from "./statement-review";
import { CarrierFiles } from "./carrier-files";
import { AccessKeys } from "./access-keys";
import { TaskFollowUp, ReminderQueue } from "./task-follow-up";
import { CorrespondenceDetail } from "./account-correspondence";
import { EmailComposer } from "./email-composer";
import type { EmailStart } from "./email-model";
import { MailboxInbox } from "./mailbox-inbox";
import { AccountWorkspace } from "./account-workspace";
import { useAccountDates } from "./account-date-view";
import { orderAccounts, type Term } from "./account-dates";
import { TaskFiles, TaskUploadProvider } from "./task-files";
import { AccountDirectory, type DirectoryPosition } from "./account-directory";
import { canonicalAccountId, sameAccount } from "./account-identity-model";
import { matchingAccountIds } from "./account-model";
import { AccountHistory, HistoryProvider, HistoryStatus, useAccountHistory } from "./history";
import { HistoryList, useMentions } from "./history-list";
import { HistoryResults } from "./history-results";
import { KeptLists, useListFilters } from "./list-filters";
import { leaveThen, type LeaveSheet } from "./leave-sheet";
import { inListOrder, listDate, workDue } from "./list-order";
import { useRowWindow } from "./row-window";
import { AccountDraftProvider } from "./account-drafts";
import { AgencyProfileForm, workspaceRecord } from "./agency-profile";
import { AgencyEditor, type EditIntent } from "./editor";
import { TeamChatProvider } from "./team-chat";
import { SessionGuard } from "./session-guard";
import { TeamManagement, TeamPage } from "./team";
import type { IdentityMe, IdentityMembership } from "./identity-model";
import { freeWorkspaceRoute } from "./free-workspace-model";
import { useWorkspaceMenu } from "./workspace-menu";
import { DueDate, DueDay, PageHeader } from "./page-header";
import { ClientLine, PhoneLink } from "./phone";
import { SuggestionBox } from "./suggestions";
import { FormsView } from "./forms";
import { PortalTeam } from "@/features/portal/portal-team";
import { useAgencyTheme } from "./theme";
import {
  PortalHome,
  PortalMenuButton,
  PortalRenewalStepper,
  PortalStatusTabs,
  PortalTopActions,
  useWorkTab,
} from "./themes/portal-parts";
import { appIcon } from "./app-icon";
import { BrandNav, BrandSchemePicker, BrandSidebarSettings, type NavItem } from "./themes/brand-parts";
import { actionLabel, eventLabel } from "./fields";
import type { PaymentStart } from "./payment-dialog";
import { FinancialTabs } from "./financial-tabs";
import {
  AgencyRequestError,
  claimLabel,
  dateLabel,
  findAccount,
  human,
  money,
  readBook,
  readArchived,
  isHistoryKind,
  recordAccount,
  recordTitle,
  request,
  singular,
  titles,
  today,
  type AgencySession,
  type AmsCommand,
  type AmsKind,
  type AmsMember,
  type AmsRecord,
  type Book,
} from "./model";
import { relatedText, searchFor } from "./search-text";
import "./workspace.css";
import "./account-workspace.css";
import "./property-schedule.css";
// Design takes load last so they override the base styles they are scoped over.
import "./themes/portal.css";
import "./themes/brand.css";
import "./picker.css";
import "./team-chat.css";

/**
 * Per-person state: account drafts and team chat start over when the person changes.
 * The session guard sits outside them, so an ended session pauses them without
 * discarding anything.
 */
function WorkspaceProviders({
  session,
  hosted,
  onResume,
  children,
}: {
  session: AgencySession;
  hosted: boolean;
  onResume: () => void;
  children: ReactNode;
}) {
  return (
    <SessionGuard session={session} hosted={hosted} onResume={onResume}>
      <AccountDraftProvider>
        <TeamChatProvider session={session}>{children}</TeamChatProvider>
      </AccountDraftProvider>
    </SessionGuard>
  );
}
import "./hosted-identity.css";
import "./connected-app-layout.css";

const DownloadExceptions = dynamic(() =>
  import("./download-exceptions").then((m) => m.DownloadExceptions),
);
const ExceptionHome = dynamic(() =>
  import("./exception-home").then((m) => m.ExceptionHome),
);
const CarrierChanges = dynamic(() =>
  import("./carrier-changes").then((m) => m.CarrierChanges),
);
const DownloadReconciliation = dynamic(() =>
  import("./download-reconciliation").then((m) => m.DownloadReconciliation),
);
const ImportDialog = dynamic(() =>
  import("./import-dialog").then((m) => m.ImportDialog),
);
const MigrationReport = dynamic(() =>
  import("./migration-report").then((m) => m.MigrationReport),
);
const AgencyBillReport = dynamic(() =>
  import("./agency-bill-report").then((m) => m.AgencyBillReport),
);
const Financials = dynamic(() =>
  import("./financials").then((m) => m.Financials),
);
const ProducerPay = dynamic(() =>
  import("./producer-pay").then((m) => m.ProducerPay),
);
const ProducerReport = dynamic(() =>
  import("./producer-pay").then((m) => m.ProducerReport),
);
const Books = dynamic(() => import("./books").then((m) => m.Books));
const PaymentDialog = dynamic(() =>
  import("./payment-dialog").then((m) => m.PaymentDialog),
);
const TransferDialog = dynamic(() =>
  import("./payment-dialog").then((m) => m.TransferDialog),
);
const Carriers = dynamic(() =>
  import("./carriers").then((m) => m.Carriers),
);
const PipelineReport = dynamic(() =>
  import("./pipeline-report").then((m) => m.PipelineReport),
);
const RenewalReport = dynamic(() =>
  import("./renewal-report").then((m) => m.RenewalReport),
);
const RenewalIntake = dynamic(() =>
  import("./renewal-intake").then((m) => m.RenewalIntake),
);
const RenewalMarketing = dynamic(() =>
  import("./renewal-marketing").then((m) => m.RenewalMarketing),
);
const Servicing = dynamic(() => import("./servicing").then((m) => m.Servicing));

type View =
  | AmsKind
  | "home"
  | "financials"
  | "reports"
  | "audit"
  | "team"
  | "inbox"
  | "portal"
  | "settings";
const nav: { view: View; label: string; icon: typeof Home }[] = [
  { view: "home", label: "My day", icon: Home },
  { view: "accounts", label: "Accounts", icon: UsersRound },
  { view: "inbox", label: "Incoming mail", icon: Inbox },
  { view: "notes", label: "Notes & email", icon: NotebookText },
  { view: "forms", label: "Forms", icon: ClipboardPen },
  { view: "opportunities", label: "Opportunities", icon: BriefcaseBusiness },
  { view: "carriers", label: "Carriers & markets", icon: Building2 },
  { view: "renewals", label: "Renewals", icon: RefreshCw },
  { view: "tasks", label: "Tasks", icon: CheckCheck },
  { view: "services", label: "Service requests", icon: ClipboardList },
  { view: "portal", label: "Client portal", icon: DoorOpen },
  { view: "policies", label: "Policy terms", icon: Layers3 },
  { view: "policychanges", label: "Scheduled endorsements", icon: ClipboardList },
  { view: "certificates", label: "Certificates", icon: FileCheck2 },
  { view: "claims", label: "Claims", icon: ShieldCheck },
  { view: "documents", label: "Documents", icon: FolderOpen },
  { view: "financials", label: "Financials", icon: Landmark },
  { view: "reports", label: "Reports", icon: SlidersHorizontal },
  { view: "audit", label: "Audit history", icon: History },
  { view: "team", label: "Team", icon: Users },
  { view: "suggestions", label: "Suggestion box", icon: Lightbulb },
];
const isPreviewTool = (view: View): view is PreviewTool => view in TOOL_PREVIEWS;
const previewNav = nav.flatMap(({ view, ...item }) => isPreviewTool(view) ? [{ ...item, view }] : []);
/** The OpenAMS overview a pending agency's OpenAMS card opens; each tool's preview opens from it. */
const OPENAMS_ROUTE = "openams";
const previewRoutes = [OPENAMS_ROUTE, ...previewNav.map(({ view }) => view)];

/** An overview, with a registered mark on the left and a tool glyph on the right. */
function PreviewCard({ label, line, icon: Icon, logo, mark, accent, current, onClick }: {
  label: string;
  line: string;
  icon: typeof Home;
  /** The app's registered logo, filling the tile in place of the icon. */
  logo?: string;
  /** Show the OpenAMS mark (the theme's logo) in place of the icon tile. */
  mark?: boolean;
  /** The card's color (#rrggbb); without one it takes the sidebar's own. */
  accent?: string;
  current: boolean;
  onClick: () => void;
}) {
  const Glyph = mark || logo ? Icon : ChevronRight;
  const style = accent ? { "--preview-card-accent": accent, "--preview-card-ink": inkOn(accent) } as CSSProperties : undefined;
  return (
    <button type="button" className="agency-preview-card" style={style} data-accent={accent ? "" : undefined}
      data-mark={mark ? "" : undefined} aria-current={current ? "page" : undefined} onClick={onClick}>
      {mark
        ? <span className="agency-mark agency-preview-card-icon" aria-hidden="true"><Layers3 size={17} /></span>
        : logo
          ? <img className="agency-preview-card-icon agency-preview-card-logo" src={logo} alt="" aria-hidden="true" width={36} height={36} />
          : <span className="agency-preview-card-icon" aria-hidden="true"><Icon size={17} /></span>}
      <span className="agency-preview-card-text">
        <strong>{label}</strong>
        <small>{line}</small>
      </span>
      <span className="agency-preview-card-glyph" aria-hidden="true"><Glyph size={17} /></span>
    </button>
  );
}

export { AgencySwitcher } from "./agency-switcher";

export { FeaturePreview };

export function FreeAgencyWorkspace({
  me, membership, apps, lockedApps = [], switcher, activate, signOut, banner, demoUrl, tourUrl,
}: {
  me: IdentityMe;
  membership: IdentityMembership;
  apps: ConnectedApp[];
  /** Registered apps this person can't open that asked to be previewed. */
  lockedApps?: PreviewApp[];
  switcher: ReactNode;
  activate?: () => Promise<void>;
  signOut: () => Promise<void>;
  banner?: ReactNode;
  demoUrl?: string;
  tourUrl?: string;
}) {
  const hash = useSyncExternalStore(subscribeHash, getHash, () => "");
  const routes = [...lockedApps.map(({ id }) => `preview/${id}`), ...previewRoutes];
  const route = freeWorkspaceRoute(hash, apps, routes);
  const app = apps.find(({ id }) => route === `app/${id}`);
  const lockedApp = lockedApps.find(({ id }) => route === `preview/${id}`);
  const preview = previewNav.find(({ view }) => view === route);
  const [notice, setNotice] = useState("");
  const menu = useWorkspaceMenu();
  useEffect(() => {
    const current = getHash();
    const destination = freeWorkspaceRoute(current, apps, [...lockedApps.map(({ id }) => `preview/${id}`), ...previewRoutes]);
    if (current !== `#${destination}`) {
      window.history.replaceState(window.history.state, "", `#${destination}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }, [apps, lockedApps, hash]);

  return (
    <div className="agency-app agency-free-workspace" data-connected-app={app ? "" : undefined}>
      {/* Narrow screens only: the content comes first, the sidebar opens from here as a drawer. */}
      <header className="agency-free-topbar" inert={menu.open}>
        <AgencyAvatar agency={membership} />
        <strong className="agency-free-topbar-name">{membership.officeLabel ?? membership.agencyName}</strong>
        <button ref={menu.button} type="button" className="agency-menu-button" aria-label="Open menu"
          aria-controls="agency-free-sidebar" aria-expanded={menu.open} onClick={menu.toggle}>
          <Menu size={22} aria-hidden="true" />
        </button>
      </header>
      {menu.open && <div className="agency-menu-scrim" aria-hidden="true" onClick={menu.close} />}
      <aside id="agency-free-sidebar" ref={menu.drawer} className="agency-sidebar"
        data-open={menu.open ? "" : undefined} role={menu.open ? "dialog" : undefined}
        aria-modal={menu.open || undefined} aria-label={menu.open ? "Menu" : undefined}>
        <div className="agency-free-identity">
          {switcher}
          <button type="button" className="agency-menu-close" aria-label="Close menu" onClick={menu.close}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="agency-free-nav">
          <h2 id="agency-available">Available</h2>
          <nav aria-labelledby="agency-available">
            {apps.map((entry) => {
              const Icon = appIcon(entry);
              return (
                <button key={entry.id} aria-current={app?.id === entry.id ? "page" : undefined} onClick={() => openWorkspacePage(`app/${entry.id}`)}>
                  <Icon size={17} /> {entry.label}
                </button>
              );
            })}
            <button aria-current={route === "team" ? "page" : undefined} onClick={() => openWorkspacePage("team")}>
              <Users size={17} /> Team
            </button>
          </nav>
          {/* Locked apps and OpenAMS itself: one card each, opening its preview. */}
          <h2 id="agency-other-tools">Our Other Tools</h2>
          <div className="agency-preview-cards" role="group" aria-labelledby="agency-other-tools">
            {lockedApps.map((entry) => (
              <PreviewCard key={entry.id} label={entry.label} line={entry.preview?.tagline ?? "Explore this app"}
                icon={appIcon({ icon: entry.icon })} logo={entry.logo} accent={entry.preview?.accent} current={lockedApp?.id === entry.id}
                onClick={() => openWorkspacePage(`preview/${entry.id}`)} />
            ))}
            <PreviewCard label="OpenAMS" line={OPENAMS_PREVIEW.tagline} icon={Layers3} mark
              current={route === OPENAMS_ROUTE || Boolean(preview)} onClick={() => openWorkspacePage(OPENAMS_ROUTE)} />
          </div>
        </div>
        <button className="agency-button quiet agency-free-signout" onClick={() => void signOut()}><LogOut size={15} /> Sign out</button>
      </aside>
      <div className="agency-body" inert={menu.open}>
        {banner}
        {notice && <div className="agency-alert" role="status">{notice}<button onClick={() => setNotice("")}>Dismiss</button></div>}
        <main id="agency-main" className={app ? "agency-connected-app-main" : "agency-main"}>
          {app ? (
            <ConnectedAppPage key={`${membership.tenantId}:${app.id}`} app={app} handoffEmail={me.email} tenantId={membership.tenantId}
              onOpenAccount={() => openWorkspacePage("accounts")} onToast={setNotice} />
          ) : route === "team" ? (
            <section className="agency-panel agency-team-panel">
              <h1>Team</h1>
              <TeamManagement session={{
                actor: { userId: me.uid, tenantId: membership.tenantId, name: membership.name, role: membership.role },
                members: [],
                workspaceName: membership.agencyName,
              }} />
            </section>
          ) : lockedApp ? (
            <AppPreview key={lockedApp.id} app={lockedApp} activate={activate} />
          ) : preview ? (
            <ToolPreview key={preview.view} view={preview.view} label={preview.label} icon={preview.icon}
              activate={activate} demoUrl={demoUrl} back={() => openWorkspacePage(OPENAMS_ROUTE)} />
          ) : route === OPENAMS_ROUTE ? (
            <OpenAmsPreview tourUrl={tourUrl} tools={previewNav} openTool={go} activate={activate} demoUrl={demoUrl} />
          ) : null}
        </main>
      </div>
    </div>
  );
}

/** Read and searched together, on one page. */
const searchKinds: AmsKind[] = ["notes", "correspondence"];
/** The same search moves between these pages. */
const searchTabs: AmsKind[] = [...searchKinds, "documents"];
const financeKinds: AmsKind[] = [
  "commissions",
  "statements",
  "invoices",
  "payments",
  "journals",
];
const isFinancial = (kind: AmsKind | null) =>
  Boolean(kind && financeKinds.includes(kind));
const accountKinds: AmsKind[] = [
  "policies",
  "policychanges",
  "renewals",
  "contacts",
  "exposures",
  "tasks",
  "notes",
  "correspondence",
  "reminders",
  "documents",
  "services",
  "claims",
  "certificates",
  "invoices",
  "commissions",
  "payments",
  "journals",
];
// On Back the browser scrolls to where a page was as soon as popstate is over, and
// hashchange comes later. The page has to be there by then, or a long list starts too high.
const subscribeHash = (callback: () => void) => {
  const events = ["popstate", "hashchange"];
  for (const event of events) window.addEventListener(event, callback);
  return () => {
    for (const event of events) window.removeEventListener(event, callback);
  };
};
const getHash = () => window.location.hash;
/** A link to one page of the workspace (`#accounts`), not to a record in it. */
export const isPageLink = (hash: string) => /^#[a-z]+$/.test(hash);
// Use Next's integrated native-history path. Direct hash assignment can leave
// its canonical URL behind and restore an older view on refresh.
const go = (view: string) => {
  if (window.location.hash !== `#${view}`) return visit(`#${view}`);
  // Already there: nothing more to go back through, but a phone's menu still closes.
  window.dispatchEvent(new HashChangeEvent("hashchange"));
};
// pushState keeps the old scroll position. Start explicit page visits at the heading
// while leaving the browser's Back/Forward scroll restoration alone.
function openWorkspacePage(view: string) {
  go(view);
  window.scrollTo({ top: 0, behavior: "instant" });
}
const dataOf = (record: AmsRecord) => record.data as Record<string, unknown>;
const accountName = (book: Book, id: string | null) => {
  const account = findAccount(book, id);
  return account ? recordTitle(account) : "";
};
const statusOf = (record: AmsRecord, timeZone = "UTC") =>
  record.archivedAt
    ? record.kind === "policies"
      ? "voided"
      : "archived"
    : record.kind === "policies"
      ? amsPolicyStatusAt(
          record.data as AmsRecord<"policies">["data"],
          today(timeZone),
        )
      : String(dataOf(record).status || dataOf(record).stage || "");
/** What a posted invoice or return still has open with each party. */
function leftToSettle(invoice: AmsRecord<"invoices">) {
  const due = invoiceDue(invoice.data);
  const back = invoice.data.type === "return";
  const open = [
    [due.client, back ? "owed to the client" : "owed by the client"],
    [due.carrier, back ? "to come back from the carrier" : "owed to the carrier"],
    [due.tax, back ? "tax to come back" : "owed in taxes"],
    [due.operating, back ? "in commission given back" : "for operating"],
  ].filter(([cents]) => cents) as [number, string][];
  return open.length
    ? open
        .map(([cents, words]) =>
          cents < 0
            ? `${money(-cents)} overpaid by the client`
            : `${money(cents)} ${words}`,
        )
        .join(" · ")
    : "Fully settled.";
}
const sum = (records: AmsRecord[], key: string) =>
  records.reduce(
    (total, record) => total + Number(dataOf(record)[key] || 0),
    0,
  );

export function AgencyWorkspace({
  local,
  hosted,
  publicDemo,
  connectedApps = [],
  previewApps = [],
}: {
  connectedApps?: ConnectedApp[];
  previewApps?: PreviewApp[];
  local: boolean;
  /**
   * The public demo (AMS_PREVIEW=public): no roles to choose; each browser gets a private
   * sandbox of the fictional agency. `link` is the way onward shown in the banner.
   */
  publicDemo?: { link: { url: string; label: string } | null };
  /** Hosted sign-in (AMS_AUTH_MODE=firebase): adds sign-out and team management. */
  hosted?: {
    signOut: () => Promise<void>;
    manageAccount?: () => Promise<void>;
    agencySwitcher?: ReactNode;
    officeLabel?: string;
    handoffEmail?: string;
    /** Called once the workspace has loaded, so notices can wait for it. */
    onReady?: () => void;
  };
}) {
  useKeptFocus();
  useKeyboardSpace();
  // Read the active route from state so a browser history change can be
  // declined before React unmounts an editor. No client drafts in web storage.
  const [hash, setHash] = useState("#home");
  const leaveSheet: LeaveSheet = useRef(null);
  useEffect(() => {
    let current = getHash();
    setHash(current);
    return subscribeHash(() => {
      const next = getHash();
      if (next === current || pageStays()) return;
      if (leaveSheet.current) return leaveSheet.current(undoMove());
      current = next;
      setHash(next);
      // What was open belongs to the page before.
      setSelected(null);
      setCertificate(null);
    });
  }, []);
  const [routePath] = hash.replace(/^#\/?/, "").split("?");
  const [path, accountId, accountTab, termId] = routePath.split("/");
  const view: View = [
    ...nav.map((item) => item.view),
    "certificateholders",
    "certificatetemplates",
    "formsubmissions",
    "settings",
    "correspondence",
    ...financeKinds,
  ].includes(path as View)
    ? (path as View)
    : "home";
  const [session, setSession] = useState<AgencySession | null>(null);
  // A Team response belongs to the session that requested it. A fresh session
  // supplies its own roster, even for the same agency.
  const teamActor = session?.actor;
  const updateMembers = useCallback((update: (rows: AmsMember[]) => AmsMember[]) => {
    setSession((current) => current && current.actor === teamActor
      ? { ...current, members: update(current.members) }
      : current);
  }, [teamActor]);
  useEffect(() => {
    const title = nav.find(item => item.view === view)?.label || human(view);
    const detail = view === "renewals" && accountId === "sheet" ? "Renewal sheet" : title;
    if (session) document.title = detail + " · OpenAMS";
  }, [view, accountId, session]);

  useEffect(() => {
    if (hash === "#settings/calendar" && session) {
      const frame = requestAnimationFrame(() => {
        const heading = document.getElementById("agency-calendar");
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView({ block: "center" });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [hash, Boolean(session)]);
  // Hosted: already narrowed by the agency's own rules (external access control).
  const allowedApps = connectedApps.filter(app => session && app.roles.includes(session.actor.role));
  const visibleNavigation = nav.filter(
                (item) =>
                  (item.view !== "financials" || session?.readableKinds.includes("invoices")) &&
                  (item.view !== "notes" || searchKinds.some((kind) => session?.readableKinds.includes(kind))) &&
                  (item.view !== "inbox" || Boolean(session?.mailboxReviewEnabled && session.writableKinds.includes("correspondence"))) &&
                  (item.view !== "forms" || Boolean(session?.formsEnabled)) &&
                  (item.view !== "portal" || Boolean(session?.portalEnabled)),
              );
  const placedApps = allowedApps.filter(app => app.position !== undefined);
  const sidebarItems = visibleNavigation.map(({view, label, icon}) => ({view: String(view), label, icon}));
  let lastIndex = -1;
  for (const app of placedApps.sort((a, b) => a.position! - b.position!)) {
    const index = Math.min(sidebarItems.length, Math.max(lastIndex + 1, app.position! - 1));
    sidebarItems.splice(index, 0, {view: `app/${app.id}`, label: app.label, icon: appIcon(app)});
    lastIndex = index;
  }
  // Everything this person can open, for the sidebar they arrange themselves (Settings).
  const sidebarChoices: NavItem[] = [
    ...visibleNavigation.map(({view, label, icon}) => ({view: String(view), label, icon})),
    ...allowedApps.map(app => ({view: `app/${app.id}`, label: app.label, icon: appIcon(app), app: true, position: app.position})),
  ];
  const activeApp = path === "app" ? allowedApps.find(app => app.id === accountId) : undefined;
  const previews = previewApps.filter(app => session && app.roles.includes(session.actor.role) && app.preview);
  const activePreview = path === "preview" ? previews.find(app => app.id === accountId) : undefined;
  const [navigationCollapsed, setNavigationCollapsed] = useState(false);
  useEffect(() => {
    try {
      setNavigationCollapsed(localStorage.getItem("openams.connected-app.navigation") === "collapsed");
    } catch {
      // Navigation remains usable when browser storage is unavailable.
    }
  }, []);
  function toggleConnectedAppNavigation() {
    const collapsed = !navigationCollapsed;
    setNavigationCollapsed(collapsed);
    try {
      localStorage.setItem("openams.connected-app.navigation", collapsed ? "collapsed" : "expanded");
    } catch {
      // Keep the selection for the current workspace.
    }
  }
  const navigationLabel = navigationCollapsed ? "Expand navigation" : "Collapse navigation";
  const onReady = hosted?.onReady;
  useEffect(() => {
    if (session) onReady?.();
  }, [session, onReady]);
  const [book, setBook] = useState<Book>({});
  const [bookReady, setBookReady] = useState(false);
  const [archived, setArchived] = useState<AmsRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [login, setLogin] = useState(false);
  const [statementImport, setStatementImport] = useState(false);
  const [importing, setImporting] = useState(false);
  // A carrier opens in a window over the directory, which stays the way it is.
  const filters = useListFilters(view === "carriers" ? view : routePath);
  const [said, setSaid] = useState("");
  const theme = useAgencyTheme();
  const [intent, openEditor] = useState<EditIntent | null>(null);
  const [payment, setPayment] = useState<PaymentStart | null>(null);
  const [transferring, setTransferring] = useState(false);
  const [certificate, setCertificate] = useState<CertificateStart | null>(null);
  /** Opens the form for an action. Payments and certificates have screens of their own. */
  function setIntent(next: EditIntent | null) {
    if (next?.action === "payment.record" && next.record?.kind === "invoices")
      setPayment({ invoice: next.record as AmsRecord<"invoices"> });
    else if (next?.kind === "certificates" && !next.action && !next.record)
      setCertificate({ accountId: next.accountId, initial: next.initial });
    else openEditor(next);
  }
  const [selected, setSelected] = useState<AmsRecord | null>(null);
  const [sourceTaskId, setSourceTaskId] = useState<string | null>(null);
  const sourceTask = selected?.kind === "documents" && sourceTaskId
    ? book.tasks?.find((r) => r.id === sourceTaskId)
    : undefined;
  const [message, setMessage] = useState<{ text: string } | null>(null);
  const say = (text: string) => setMessage({ text });
  // It goes away by itself, or with the next press. Another one starts the time over.
  useEffect(() => {
    if (!message) return;
    const hide = () => setMessage(null);
    const timer = setTimeout(hide, 5000);
    const presses = ["pointerdown", "keydown"];
    for (const press of presses) window.addEventListener(press, hide, true);
    return () => {
      clearTimeout(timer);
      for (const press of presses) window.removeEventListener(press, hide, true);
    };
  }, [message]);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState("");
  const [resetDemo, setResetDemo] = useState(false);
  const demoPending = useRef<{
    commandId: string;
    restart: boolean;
    expectedTenantId: string | null;
  } | null>(null);
  const demoFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const portalView = view === "portal";
  /** Reads the agency again. In place, the page stays up meanwhile, behind a window. */
  const refresh = useCallback(function read(onLoaded?: (book: Book) => void, inPlace = false) {
    if (!inPlace && leaveSheet.current) {
      leaveSheet.current(() => void read(onLoaded));
      return Promise.resolve();
    }
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setLoading(true);
    return request<AgencySession>("session", { signal: abort.signal })
      .then(async (nextSession) => {
        if (abort.signal.aborted) return;
        setSession(nextSession);
        if (!inPlace) setBookReady(false);
        const nextBook = portalView ? {} : await readBook(nextSession, abort.signal);
        if (abort.signal.aborted) return;
        setBook(nextBook);
        setBookReady(!portalView);
        setLogin(false);
        setError("");
        onLoaded?.(nextBook);
      })
      .catch((failure: unknown) => {
        if (abort.signal.aborted) return;
        setError(
          failure instanceof Error
            ? failure.message
            : "Unable to open the agency.",
        );
        setLogin(
          failure instanceof AgencyRequestError && failure.status === 401,
        );
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
  }, [portalView]);
  useEffect(() => {
    void refresh();
    return () => controller.current?.abort();
  }, [refresh]);
  /** Opens the import on the clients there are now. A colleague may have brought some in. */
  const openImport = () => {
    void refresh(() => setImporting(true), true);
  };
  const account = book.accounts?.find(
    (record) => record.id === canonicalAccountId(book, accountId),
  );
  const activeKind: AmsKind | null =
    view === "accounts" && accountId
      ? accountKinds.includes(accountTab as AmsKind)
        ? (accountTab as AmsKind)
        : "policies"
      : view in titles
        ? (view as AmsKind)
        : null;
  const writable =
    activeKind &&
    session?.writableKinds.includes(activeKind) &&
    ![
      "payments",
      "journals",
      "policychanges",
      "reminders",
      "correspondence",
      "workspace",
      "producerpay",
      "accounting",
    ].includes(activeKind);
  // The whole agency's notes, email, files or reminders: read a page at a time.
  // The working directory view survives opening accounts and their tabs.
  const directory = activeKind === "accounts" && !accountId;
  const renewalList = useRenewalList(session);
  const workTab = useWorkTab(session);
  const directoryPosition = useRef<DirectoryPosition | null>(null);
  const dates = useAccountDates(session, book, directory);
  const {query, status, setQuery, setStatus} = directory ? dates : filters;
  const paged = Boolean(activeKind && isHistoryKind(activeKind) && !accountId);
  /** Takes off the search and status, when there are any to take off. */
  const showAll =
    (paged ? said : query).trim() || status !== "all"
      ? () => {
          setSaid("");
          filters.clear(routePath);
        }
      : undefined;
  useEffect(() => {
    if (status !== "archived" || !activeKind || paged) return;
    const abort = new AbortController();
    readArchived(activeKind, abort.signal, accountId || undefined)
      .then((rows) => setArchived(rows))
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [activeKind, status, paged, accountId]);
  const mentions = useMentions(
    activeKind === "accounts" && status !== "archived" && !dates.prefix ? query : "",
    session?.readableKinds || [],
  );
  const matchingAccounts =
    activeKind === "accounts" && !dates.prefix && query.trim()
      ? matchingAccountIds(book, query, session?.readableKinds || [])
      : null;
  for (const id of mentions?.ids || [])
    matchingAccounts?.add(canonicalAccountId(book, id)!);
  const listed = useMemo(
    () =>
      activeKind
        ? inListOrder(
            status === "archived"
              ? archived.filter((row) => row.kind === activeKind)
              : book[activeKind] || [],
            (record) => statusOf(record, session?.timeZone),
          )
        : [],
    [activeKind, status, archived, book, session?.timeZone],
  );
  const related = useMemo(() => relatedText(book), [book]);
  const finds = searchFor(query);
  const filtered = listed.filter(
    (record) =>
      (!accountId || sameAccount(book, recordAccount(record), accountId)) &&
      !(
        record.kind === "accounts" &&
        (record as AmsRecord<"accounts">).data.consolidation
      ) &&
      (status === "all" || statusOf(record, session?.timeZone) === status) &&
      (dates.prefix ||
        matchingAccounts?.has(record.id) ||
        finds(record, ...related(record))),
  );
  const records = orderAccounts(filtered, dates.terms, dates.view, dates.prefix);
  const add =
    activeKind && writable
      ? activeKind === "statements"
        ? "Import statement"
        : activeKind === "documents"
          ? "Upload document"
          : activeKind === "certificates"
            ? "New certificate"
            : `New ${singular[activeKind]}`
      : undefined;
  const newRecord = add && (
    <button
      className="agency-button primary"
      onClick={() =>
        activeKind === "statements"
          ? setStatementImport(true)
          : setIntent({ kind: activeKind!, accountId })
      }
    >
      <Plus size={16} />
      {add}
    </button>
  );
  /** Brings the counts of waiting carrier files up to date without loading the book. */
  const recount = useCallback(() => {
    request<AgencySession>("session")
      .then((next) =>
        setSession((previous) =>
          previous?.actor.tenantId === next.actor.tenantId
            ? {
                ...previous,
                carrierChangesWaiting: next.carrierChangesWaiting,
                carrierDocumentsWaiting: next.carrierDocumentsWaiting,
              }
            : previous,
        ),
      )
      .catch(() => {});
  }, []);
  function navigate(next: string) {
    if ("#" + next === hash) showPage(next);
    else leaveThen(leaveSheet, () => showPage(next));
  }
  function showPage(next: string) {
    // Opening a page starts its list over. Going back to it, from the browser or from
    // something opened out of it, finds it as it was left.
    const [page] = next.split("?");
    if (view !== page || !accountId) {
      filters.clear(page);
      if (page === "accounts") {
        dates.restart();
        directoryPosition.current = null;
      }
      if (page === "renewals") renewalList.restart();
    }
    if ((searchTabs as string[]).includes(page) && !(searchTabs as string[]).includes(view))
      setSaid("");
    setSelected(null);
    openWorkspacePage(next);
  }
  function saved(records: AmsRecord[], announce = true) {
    const setup = records.find((r) => r.kind === "workspace") as
      AmsRecord<"workspace"> | undefined;
    if (setup)
      setSession((previous) =>
        previous
          ? {
              ...previous,
              workspaceName: setup.data.name,
              timeZone: setup.data.timeZone,
              calendarConfigured: true,
              defaultOwnerId: setup.data.defaultOwnerId,
            }
          : previous,
      );
    setArchived((previous) =>
      previous.filter(
        (row) =>
          !records.some(
            (record) => record.kind === row.kind && record.id === row.id,
          ),
      ),
    );
    setBook((previous) => {
      const next = { ...previous };
      for (const record of records) {
        const rows = [...(next[record.kind] || [])];
        const index = rows.findIndex((row) => row.id === record.id);
        if (index === -1) rows.push(record);
        else rows[index] = record;
        next[record.kind] = rows.filter((row) => !row.archivedAt);
        if (record.kind === "accounts")
          next.archivedAccounts = [
            ...(next.archivedAccounts || []).filter(
              (row) => row.id !== record.id,
            ),
            ...(record.archivedAt ? [record as AmsRecord<"accounts">] : []),
          ];
      }
      return next;
    });
    // Several changes saved together can each hold it. The last one is current.
    setSelected(
      (previous) =>
        records.findLast(
          (record) =>
            record.id === previous?.id && record.kind === previous.kind,
        ) || previous,
    );
    if (announce && records.length) say("Saved");
    if (
      account &&
      records.some(
        (record) =>
          record.kind === "accounts" &&
          record.id === account.id &&
          record.archivedAt,
      )
    ) {
      navigate("accounts");
      dates.showArchived();
      say("Account archived. Its records and history are retained.");
    }
  }
  function openRecord(record: AmsRecord) {
    setSourceTaskId(selected?.kind === "tasks" && record.kind === "documents" ? selected.id : null);
    if (record.kind === "accounts" && !record.archivedAt)
      navigate(`accounts/${record.id}`);
    else if (record.kind === "renewalsheets") {
      navigate(planPath(book, record as AmsRecord<"renewalsheets">));
    }
    else if (record.kind === "opportunities") navigate(`opportunities/${record.id}`);
    else setSelected(record);
  }
  async function localSignIn(
    role: string,
    mode = session?.demo ? "demo" : "agency",
  ) {
    setError("");
    try {
      await request("local-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role, mode }),
      });
      setSession(null);
      setBook({});
      setSaid("");
      filters.clear();
      setSelected(null);
      setIntent(null);
      setLoading(true);
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Sign-in failed.");
    }
  }
  /**
   * Public demo: opens a private sandbox for this browser, or a fresh one in its place. A
   * fresh one starts on My day; the first one opens the page its link names (a preview's
   * "Try it live" link, `#accounts`).
   */
  const sandboxFlight = useRef(false);
  async function openSandbox(keepView = false) {
    if (sandboxFlight.current) return;
    sandboxFlight.current = true;
    setDemoBusy(true);
    setDemoError("");
    try {
      await request("demo-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      setSession(null);
      setBook({});
      setSaid("");
      filters.clear();
      setSelected(null);
      setIntent(null);
      setResetDemo(false);
      setLoading(true);
      if (!keepView || !isPageLink(window.location.hash)) go("home");
      await refresh();
    } catch (failure) {
      setDemoError(
        failure instanceof Error
          ? failure.message
          : "The demo couldn't be prepared. Try again.",
      );
    } finally {
      sandboxFlight.current = false;
      setDemoBusy(false);
    }
  }
  // A visitor with no sandbox yet (or one that has ended) gets one without asking.
  const sandboxOpened = useRef(false);
  useEffect(() => {
    if (!publicDemo || !login || session || sandboxOpened.current) return;
    sandboxOpened.current = true;
    void openSandbox(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publicDemo, login, session]);
  async function startDemo(restart = false) {
    if (demoFlight.current) return;
    demoFlight.current = true;
    setDemoBusy(true);
    setDemoError("");
    demoPending.current ||= {
      commandId: crypto.randomUUID(),
      restart,
      expectedTenantId: session?.demo?.tenantId ?? null,
    };
    try {
      await request("local-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "admin",
          // Keep a failed reset inside the fictional tenant. Switching back to
          // the agency here would leave demo UI paired with an agency cookie.
          mode: session?.demo ? "demo" : "agency",
        }),
      });
      await request("demo/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(demoPending.current),
      });
      await localSignIn("admin", "demo");
      demoPending.current = null;
      setResetDemo(false);
      go("home");
    } catch (failure) {
      const uncertain =
        !(failure instanceof AgencyRequestError) ||
        failure.status >= 500 ||
        failure.status === 408;
      if (!uncertain) demoPending.current = null;
      setDemoError(
        uncertain
          ? "Demo preparation could not be confirmed. Retry safely to resume the same copy."
          : failure.message,
      );
    } finally {
      demoFlight.current = false;
      setDemoBusy(false);
    }
  }
  if (!session && publicDemo && login && !loading)
    return (
      <div className="agency-bootstrap">
        <div className="agency-mark">
          <Layers3 size={25} />
        </div>
        <span className="agency-overline">OpenAMS</span>
        <h1>
          {demoError ? "The demo couldn't open" : "Preparing your demo agency…"}
        </h1>
        {demoError ? (
          <>
            <p role="alert">{demoError}</p>
            <button
              className="agency-button primary"
              disabled={demoBusy}
              onClick={() => void openSandbox()}
            >
              Try again
            </button>
          </>
        ) : (
          <Loader2 className="agency-spin" />
        )}
        <small>
          A private copy with fictional records · Nothing here contacts anyone
        </small>
      </div>
    );
  if (!session)
    return (
      <div className="agency-bootstrap">
        <div className="agency-mark">
          <Layers3 size={25} />
        </div>
        <span className="agency-overline">OpenAMS</span>
        <h1>
          {loading
            ? "Opening your agency…"
            : local && login
              ? "Your working agency workspace"
              : "Agency management"}
        </h1>
        {loading ? (
          <Loader2 className="agency-spin" />
        ) : (
          <>
            <p>
              {local && login
                ? "Choose a local test role. Records and uploaded files stay on this computer between sessions."
                : error}
            </p>
            {local && login ? (
              <div className="agency-login-roles">
                {["admin", "member", "accountant", "viewer"].map((role) => (
                  <button
                    key={role}
                    onClick={() => void localSignIn(role)}
                    className={`agency-button ${role === "admin" ? "primary" : ""}`}
                  >
                    Continue as {role}
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            ) : (
              <button className="agency-button" onClick={() => void refresh()}>
                Try again
              </button>
            )}
            {local && login && error !== "Choose a local test session." && (
              <p role="alert">{error}</p>
            )}
            {local && login && (
              <div className="agency-bootstrap-demo">
                <button
                  className="agency-button"
                  disabled={demoBusy}
                  onClick={() => void startDemo()}
                >
                  <Compass size={16} />
                  {demoBusy ? "Preparing demo…" : "Explore demo agency"}
                </button>
                {demoError && <p role="alert">{demoError}</p>}
              </div>
            )}
            {!local && login && (
              <a className="agency-button primary" href="/">
                Sign in again
              </a>
            )}
            <small>
              {local
                ? "Isolated development · No carrier actions or live payments"
                : "Access is verified against your agency membership."}
            </small>
          </>
        )}
      </div>
    );
  // Unknown until the agency's records are here. The client portal doesn't load them.
  const openTasks = bookReady
    ? (book.tasks || []).filter(
        (r) => statusOf(r, session.timeZone) !== "done",
      ).length
    : null;
  const demoActions = {
    restart: () => setResetDemo(true),
    ...(publicDemo
      ? { link: publicDemo.link }
      : {
          exit: () =>
            leaveThen(leaveSheet, () => {
              void localSignIn("admin", "agency");
              go("home");
            }),
        }),
  };
  return (
    <WorkspaceProviders
      key={`${session.actor.tenantId}:${session.actor.userId}:${session.actor.role}`}
      session={session}
      hosted={Boolean(hosted)}
      // Signed in again, and that window is gone. Any other one stays as they left it.
      onResume={() =>
        window.setTimeout(() => {
          if (!leaveSheet.current && !document.querySelector("[role=dialog][data-state=open]"))
            void refresh(undefined, true);
        })
      }
    >
      <TaskUploadProvider>
      <HistoryProvider book={book} setBook={setBook} session={session}>
      <KeptLists value={filters.kept}>
      <div
        className="agency-app"
        data-brand="openams"
        data-connected-app={activeApp ? "" : undefined}
        data-navigation-collapsed={activeApp && navigationCollapsed ? "" : undefined}
      >
        <a
          href="#agency-main"
          className="agency-skip"
          onClick={(event) => {
            // The address names the page, so only the keyboard moves.
            event.preventDefault();
            document.getElementById("agency-main")?.focus();
          }}
        >
          Skip to workspace
        </a>
        <aside id="agency-sidebar" className="agency-sidebar">
          <button className="agency-brand" title="OpenAMS" onClick={() => navigate("home")}>
            <span className="agency-mark">
              <Layers3 size={21} />
            </span>
            <span>
              <img className="agency-brand-name" src="/brand/openams-wordmark.svg" width={128} height={26} alt="OpenAMS" />
              {hosted?.officeLabel ? <span className="mobile-office">{hosted.officeLabel}</span> : <small>Agency management</small>}
            </span>
          </button>
          {activeApp && (
            <button
              type="button"
              className="agency-navigation-toggle"
              aria-controls="agency-sidebar"
              aria-expanded={!navigationCollapsed}
              aria-label={navigationLabel}
              title={navigationLabel}
              onClick={toggleConnectedAppNavigation}
            >
              {navigationCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            </button>
          )}
          <PortalMenuButton />
          {hosted?.agencySwitcher ?? <div className="agency-org">
            <Building2 size={17} />
            <span>
              {session.workspaceName}
              <small>
                {publicDemo
                  ? "Demo"
                  : local
                    ? "Local development"
                    : human(session.actor.role)}
              </small>
            </span>
          </div>}
          {theme === "brand" ? (
            <BrandNav
              items={sidebarChoices}
              isCurrent={(target) => activePreview ? false : activeApp ? target === `app/${activeApp.id}` :
                view === target || (target === "notes" && view === "correspondence") || (target === "financials" && financeKinds.includes(view as AmsKind))}
              navigate={navigate}
              taskCount={openTasks}
              demo={session.demo ? { busy: demoBusy, ...demoActions } : null}
            />
          ) : (
            <nav aria-label="Agency navigation">
              {sidebarItems.map(({ view: target, label, icon: Icon }) => (
                  <button
                    key={target}
                    aria-current={
                      (activePreview ? false : activeApp ? target === `app/${activeApp.id}` : view === target ||
                        (target === "notes" && view === "correspondence") ||
                        (target === "financials" && financeKinds.includes(view as AmsKind)))
                        ? "page"
                        : undefined
                    }
                    title={label}
                    onClick={() => navigate(target)}
                  >
                    <Icon size={17} />
                    <span>{label}</span>
                    {target === "tasks" && openTasks !== null && (
                      <em>{openTasks}</em>
                    )}
                  </button>
                ))}
            </nav>
          )}
          {theme !== "brand" && allowedApps.some(app => app.position === undefined) && (
            <nav aria-label="Connected apps">
              {allowedApps.filter(app => app.position === undefined).map(app => {
                const Icon = appIcon(app);
                return (
                  <button key={app.id} aria-current={activeApp?.id === app.id ? "page" : undefined}
                    title={app.label} onClick={() => navigate(`app/${app.id}`)}>
                    <Icon size={17} />
                    <span>{app.label}</span>
                  </button>
                );
              })}
            </nav>
          )}
          {previews.length > 0 && <div className="agency-preview-cards" role="group" aria-label="Explore tools">
            {previews.map(entry => <PreviewCard key={entry.id} label={entry.label} line={entry.preview?.tagline ?? "Explore this app"}
              icon={appIcon({ icon: entry.icon })} logo={entry.logo} accent={entry.preview?.accent} current={activePreview?.id === entry.id}
              onClick={() => navigate(`preview/${entry.id}`)} />)}
          </div>}
          <div className="agency-sidebar-bottom">
            <button
              className="agency-person"
              title={session.actor.name}
              onClick={() => navigate("settings")}
            >
              <span className="agency-avatar" aria-hidden="true">
                {theme === "brand"
                  ? session.actor.name
                      .split(/\s+/)
                      .map((word) => word[0])
                      .join("")
                      .slice(0, 2)
                      .toUpperCase()
                  : session.actor.name.slice(0, 1)}
              </span>
              <span>
                {session.actor.name}
                <small>{human(session.actor.role)}</small>
              </span>
              <Settings2 size={16} />
            </button>
            {hosted?.manageAccount && (
              <button
                className="agency-signout"
                title="Manage account"
                onClick={() => void hosted.manageAccount?.()}
              >
                <Settings2 size={15} />
                <span>Manage account</span>
              </button>
            )}
            {hosted && (
              <button
                className="agency-signout"
                title="Sign out"
                onClick={() => leaveThen(leaveSheet, () => void hosted.signOut())}
              >
                <LogOut size={15} />
                <span>Sign out</span>
              </button>
            )}
          </div>
        </aside>
        <div className="agency-body">
          {session.demo && (
            <DemoBanner
              busy={demoBusy}
              publicDemo={Boolean(publicDemo)}
              {...demoActions}
            />
          )}
          {/* The OpenAMS take has no top bar: pages open on their own heading and the
              person sits at the foot of the sidebar. */}
          {theme !== "brand" && !activeApp && (
            <header className="agency-topbar">
              <div>
                {account ? (
                  <button
                    className="account-breadcrumb"
                    onClick={() => navigate("accounts")}
                  >
                    Accounts
                  </button>
                ) : (
                  <span>Workspace</span>
                )}
                <ChevronRight size={14} />
                <strong>
                  {account
                    ? recordTitle(account)
                    : nav.find((item) => item.view === view)?.label ||
                      (view === "settings"
                        ? "Settings"
                        : titles[view as AmsKind])}
                </strong>
              </div>
              <div>
                <span className={`agency-live ${loading ? "syncing" : ""}`}>
                  <i />
                  {loading ? "Refreshing" : "Connected"}
                </span>
                <button
                  className="agency-icon-button"
                  aria-label="Refresh agency records"
                  disabled={loading}
                  onClick={() => void refresh()}
                >
                  <RefreshCw size={16} />
                </button>
                <span className="agency-top-role">
                  {publicDemo
                    ? "Demo · fictional data"
                    : local
                      ? "Local · persistent data"
                      : "Agency workspace"}
                </span>
                <PortalTopActions
                  session={session}
                  openTasks={openTasks}
                  showTasks={() => navigate("tasks")}
                  showSettings={() => navigate("settings")}
                />
              </div>
            </header>
          )}
          <main id="agency-main" tabIndex={-1} className={activeApp ? "agency-connected-app-main" : "agency-main"}>
            {error && (
              <div className="agency-alert" role="alert">
                {error}
                <button onClick={() => void refresh()}>Retry</button>
              </div>
            )}
            {/* Always here, so a screen reader hears what is put in it. */}
            <div role="status" aria-live="polite">
              {message && (
                <div className="agency-save-message">
                  <Check size={15} />
                  {message.text}
                </div>
              )}
            </div>
            {demoError && (
              <div className="agency-alert" role="alert">
                {demoError}
                <button disabled={demoBusy} onClick={() => void startDemo()}>
                  Retry demo preparation
                </button>
              </div>
            )}
            {activePreview ? (
              <AppPreview key={activePreview.id} app={activePreview} />
            ) : activeApp ? (
              <ConnectedAppPage
                key={`${session.actor.tenantId}:${activeApp.id}`}
                app={activeApp}
                tenantId={session.actor.tenantId}
                handoffEmail={hosted?.handoffEmail}
                onOpenAccount={id => {
                  if (findAccount(book, id)) navigate(`accounts/${id}`);
                }}
                onToast={say}
              />
            ) : portalView && !session.portalEnabled ? (
              <section>
                <p role="alert">The client portal is off for this agency, or your role does not include it.</p>
                <button className="agency-button" onClick={() => navigate("home")}>
                  Back to My day
                </button>
              </section>
            ) : !portalView && !bookReady ? (
              loading && <p role="status">Opening agency records…</p>
            ) : (view === "financials" || isFinancial(activeKind)) &&
              !session.readableKinds.includes("invoices") ? (
              <section>
                <p role="alert">
                  Your role doesn’t include financials. An administrator, a
                  manager or an accountant can open this page.
                </p>
                <button className="agency-button" onClick={() => navigate("home")}>
                  Back to My day
                </button>
              </section>
            ) : view === "home" ? (
              <HomeView
                chosen={workTab}
                assignedOffice={Boolean(hosted?.officeLabel)}
                book={book}
                session={session}
                open={openRecord}
                navigate={navigate}
                create={setIntent}
                saved={saved}
              />
            ) : view === "documents" &&
              (accountId === "changes" || accountId === "reconcile" || accountId === "exceptions") &&
              !session.carrierFilesEnabled ? (
              <section>
                <p role="alert">A manager or administrator can review carrier files when the inbox is enabled.</p>
                <button className="agency-button" onClick={() => navigate("documents")}>
                  Back to documents
                </button>
              </section>
            ) : view === "documents" &&
              accountId === "exceptions" &&
              session.carrierFilesEnabled ? (
              <DownloadExceptions
                key={routePath}
                book={book}
                session={session}
                saved={saved}
                navigate={navigate}
                open={openRecord}
                refresh={refresh}
                initial={accountTab}
              />
            ) : view === "documents" &&
              accountId === "changes" &&
              session.carrierFilesEnabled ? (
              <CarrierChanges
                key={routePath}
                left={recount}
                book={book}
                session={session}
                saved={saved}
                navigate={navigate}
                open={openRecord}
                refresh={refresh}
                target={accountTab}
                file={termId}
              />
            ) : view === "documents" &&
              accountId === "reconcile" &&
              session.carrierFilesEnabled ? (
              <DownloadReconciliation
                key={routePath}
                book={book}
                session={session}
                saved={saved}
                navigate={navigate}
                open={openRecord}
                target={accountTab}
                file={termId}
              />
            ) : view === "renewals" && (!accountId || accountId === "sheet") && hash !== "#renewals?records" ? (
              <RenewalDashboard key={JSON.stringify([session.actor.tenantId, session.actor.userId])}
                listState={renewalList} leaveSheet={leaveSheet} book={book} session={session} saved={saved}
                actionId={new URLSearchParams(hash.split("?")[1]).get("step") || undefined}
                navigate={navigate} open={openRecord} accountId={accountTab} date={termId} />
            ) : view === "renewals" && accountId === "intake" ? (
              <RenewalIntake key={routePath} kind={accountTab} id={termId}
                session={session} book={book} open={openRecord} saved={saved} navigate={navigate} />
            ) : view === "renewals" && accountId === "marketing" ? (
              <RenewalMarketing
                key={routePath}
                book={book}
                session={session}
                saved={saved}
                navigate={navigate}
                open={openRecord}
                edit={setIntent}
                caseId={accountTab}
                policyId={termId}
              />
            ) : view === "services" && accountId === "postbind" ? (
              <Servicing
                key={routePath}
                book={book}
                session={session}
                saved={saved}
                navigate={navigate}
                open={openRecord}
                edit={setIntent}
                policyId={accountTab}
              />
            ) : view === "opportunities" ? (
              <Opportunities key={routePath} book={book} session={session} saved={saved}
                navigate={navigate} open={openRecord} route={accountId} sourceId={accountTab} />
            ) : view === "carriers" ? (
              <Carriers key={accountId || "list"} book={book} session={session} saved={saved}
                route={accountId} navigate={navigate} edit={setIntent} />
            ) : view === "inbox" ? (
              <MailboxInbox
                session={session}
                book={book}
                refreshBook={(id) => void refresh(() => {
                  if (!id) return;
                  void request<{ record: AmsRecord }>(`records/correspondence/${encodeURIComponent(id)}`)
                    .then(({ record }) => {
                      if (getHash().startsWith("#inbox")) openRecord(record);
                    })
                    .catch(() => say("Email filed. Open its account to read it."));
                })}
                routeRenewal={session.writableKinds.includes("renewals")
                  ? id => navigate("renewals/intake/mail/" + id) : undefined}
                openAccount={(id) => navigate(`accounts/${id}`)}
              />
            ) : view === "reports" && accountId === "migration" && ["admin", "manager"].includes(session.actor.role) ? (
              <MigrationReport key={session.actor.tenantId} book={book} session={session} navigate={navigate} openRecord={setSelected} saved={saved} />
            ) : view === "reports" && accountId === "agency-bill" && amsCanRead(session.actor.role, "journals") ? (
              <AgencyBillReport book={book} session={session} navigate={navigate} openRecord={openRecord} />
            ) : view === "reports" && accountId === "renewals" && canViewRenewalReport(session) ? (
              <RenewalReport book={book} session={session} navigate={navigate} />
            ) : view === "reports" && accountId === "pipeline" && book.opportunities ? (
              <PipelineReport book={book} session={session} navigate={navigate} />
            ) : view === "financials" &&
              accountId === "producers" &&
              session.readableKinds.includes("producerpay") ? (
              <>
                <PageHeader
                  eyebrow="AGENCY FINANCIALS"
                  title="Producer pay"
                  description="What each producer has earned, their statements and their rates."
                />
                <FinancialTabs current="financials/producers" navigate={navigate} />
                <ProducerPay
                  book={book}
                  session={session}
                  navigate={navigate}
                  open={openRecord}
                  saved={saved}
                  route={[accountTab, termId].filter(Boolean)}
                />
              </>
            ) : view === "financials" &&
              accountId === "books" &&
              session.readableKinds.includes("accounting") ? (
              <>
                <PageHeader
                  eyebrow="AGENCY FINANCIALS"
                  title="Books"
                  description="A month at a time: check it against the bank, close it and take it to QuickBooks."
                />
                <FinancialTabs current="financials/books" navigate={navigate} />
                <Books
                  book={book}
                  session={session}
                  navigate={navigate}
                  open={openRecord}
                  saved={saved}
                />
              </>
            ) : view === "financials" && session.readableKinds.includes("invoices") ? (
              <>
                <PageHeader
                  eyebrow="AGENCY FINANCIALS"
                  title="Financials"
                  description="What to bill, collect, pay and move, from everything recorded here."
                />
                <FinancialTabs current="financials" navigate={navigate} />
                <Financials
                  book={book}
                  session={session}
                  navigate={navigate}
                  open={openRecord}
                  edit={setIntent}
                  pay={setPayment}
                  transfer={() => setTransferring(true)}
                />
              </>
            ) : view === "reports" ? (
              <Reports book={book} session={session} navigate={navigate} />
            ) : view === "audit" ? (
              <AuditView book={book} />
            ) : view === "suggestions" ? (
              <SuggestionBox book={book} session={session} saved={saved} />
            ) : view === "forms" || view === "formsubmissions" ? (
              <FormsView
                book={book}
                session={session}
                saved={saved}
                route={
                  view === "formsubmissions"
                    ? ["submissions"]
                    : [accountId, accountTab].filter(Boolean)
                }
                navigate={navigate}
              />
            ) : view === "portal" ? (
              <PortalTeam
                key={[session.actor.tenantId, session.actor.userId, routePath].join("/")}
                requestId={accountId === "inbox" ? accountTab : undefined}
                role={session.actor.role}
                route={accountId || ""}
                navigate={navigate}
                certificate={
                  session.writableKinds.includes("certificates")
                    ? (start) => {
                        navigate("certificates");
                        setCertificate(start);
                      }
                    : undefined
                }
                hosted={Boolean(hosted)}
              />
            ) : view === "team" ? (
              <TeamPage
                session={session}
                local={local}
                hosted={Boolean(hosted)}
                updateMembers={updateMembers}
                signIn={localSignIn}
              />
            ) : view === "settings" ? (
              <Settings
                session={session}
                setup={workspaceRecord(book)}
                saved={saved}
                navigate={navigate}
                openImport={openImport}
                sidebarChoices={sidebarChoices}
              />
            ) : view === "accounts" &&
              account &&
              (!accountTab || accountTab === "overview") ? (
              <AccountWorkspace
                activeTab={new URLSearchParams(hash.split("?")[1]).get("tab")}
                archive={(kind) => {
                  navigate(`accounts/${account.id}/${kind}`);
                  filters.setStatus("archived", `accounts/${account.id}/${kind}`);
                }}
                key={`${account.id}:${session.actor.userId}:${session.actor.role}`}
                account={account as AmsRecord<"accounts">}
                book={book}
                session={session}
                edit={setIntent}
                navigate={navigate}
                open={openRecord}
                saved={saved}
              />
            ) : (
              <>
                {accountId ? (
                  <>
                    {account ? (
                      <AccountHeader
                        account={account}
                        book={book}
                        session={session}
                        local={local}
                        edit={() =>
                          setIntent({ kind: "accounts", record: account })
                        }
                        back={() => navigate("accounts")}
                      />
                    ) : (
                      <p role="alert">
                        This account is not available in your agency.
                      </p>
                    )}
                    <div
                      className="account-legacy-navigation"
                      aria-label="Account records"
                    >
                      <button
                        className="account-text-button"
                        onClick={() => navigate(`accounts/${accountId}`)}
                      >
                        <ArrowLeft size={15} />
                        Account overview
                      </button>
                      <select
                        aria-label="Account record type"
                        value={activeKind || "policies"}
                        onChange={(event) =>
                          navigate(
                            `accounts/${accountId}/${event.target.value}`,
                          )
                        }
                      >
                        {accountKinds
                          .filter((kind) =>
                            session.readableKinds.includes(kind),
                          )
                          .map((kind) => (
                            <option key={kind} value={kind}>
                              {titles[kind]}
                              {!isHistoryKind(kind) &&
                                ` · ${
                                  (book[kind] || []).filter((record) =>
                                    sameAccount(
                                      book,
                                      recordAccount(record),
                                      accountId,
                                    ),
                                  ).length
                                }`}
                            </option>
                          ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <PageHeader
                    eyebrow={
                      financeKinds.includes(activeKind!)
                        ? "AGENCY FINANCIALS"
                        : "AGENCY WORKSPACE"
                    }
                    title={
                      searchKinds.includes(activeKind!)
                          ? "Notes & email"
                          : activeKind
                            ? titles[activeKind]
                            : ""
                    }
                    description={
                      activeKind === "renewals"
                        ? "A clear next step for every expiring relationship."
                        : activeKind === "accounts"
                          ? "The whole client relationship, in one place."
                          : activeKind === "policies"
                            ? "Distinct policy terms, carrier evidence, and a durable transaction history."
                            : activeKind === "invoices"
                              ? "Agency-bill invoicing and a traceable record of receipts and remittances."
                              : searchKinds.includes(activeKind!)
                              ? "Search what was said, across every account."
                              : ""
                    }
                  >
                    {activeKind === "documents" &&
                      !accountId &&
                      session.carrierFilesEnabled && (
                        <button
                          className="agency-button"
                          onClick={() => navigate("documents/reconcile")}
                        >
                          <ClipboardList size={16} /> Download reconciliation
                        </button>
                      )}
                    {activeKind === "renewals" && (
                      <button className="agency-button" onClick={() => navigate("renewals")}>Dashboard</button>
                    )}
                    {activeKind === "renewals" && (
                      <button
                        className="agency-button"
                        onClick={() => navigate(marketingPath())}
                      >
                        <RefreshCw size={16} /> Renewal marketing
                      </button>
                    )}
                    {(activeKind === "services" ||
                      activeKind === "policies") && (
                      <button
                        className="agency-button"
                        onClick={() => navigate(servicingPath())}
                      >
                        <ClipboardList size={16} /> Post-bind servicing
                      </button>
                    )}
                  </PageHeader>
                )}
                {searchTabs.includes(activeKind!) && !accountId && (
                  <nav className="agency-tabs" aria-label="Notes, email and documents">
                    {searchTabs
                      .filter((kind) => session.readableKinds.includes(kind))
                      .map((kind) => (
                        <button
                          key={kind}
                          aria-current={activeKind === kind ? "page" : undefined}
                          onClick={() => navigate(kind)}
                        >
                          {kind === "correspondence" ? "Filed email" : titles[kind]}
                        </button>
                      ))}
                  </nav>
                )}
                {isFinancial(activeKind) && !accountId && (
                  <FinancialTabs current={activeKind!} navigate={navigate} />
                )}
                {[
                  "certificates",
                  "certificateholders",
                  "certificatetemplates",
                ].includes(activeKind || "") && (
                  <nav
                    className="agency-tabs"
                    aria-label="Certificate workflow"
                  >
                    {(
                      [
                        "certificates",
                        "certificateholders",
                        "certificatetemplates",
                      ] as const
                    ).map((kind) => (
                      <button
                        key={kind}
                        aria-current={activeKind === kind ? "page" : undefined}
                        onClick={() => navigate(kind)}
                      >
                        {titles[kind]}
                      </button>
                    ))}
                  </nav>
                )}
                {activeKind === "certificatetemplates" && (
                  <CertificateTemplates
                    book={book}
                    session={session}
                    saved={saved}
                    leaveSheet={leaveSheet}
                  />
                )}
                {activeKind && paged && (
                  <HistoryList
                    // One search box, so a search carries from notes to email to documents.
                    key={searchTabs.includes(activeKind) ? "said" : activeKind}
                    text={said}
                    setText={setSaid}
                    kind={activeKind}
                    book={book}
                    status={status}
                    setStatus={setStatus}
                    exportRecords={(rows) => downloadCsv(rows, book)}
                    openAccount={openRecord}
                    table={(rows, count, search, texts) => searchKinds.includes(activeKind) ||
                      (activeKind === "documents" && search) ? (
                      <HistoryResults
                        records={rows as AmsRecord<"notes" | "correspondence" | "documents">[]}
                        count={count}
                        search={search}
                        texts={texts}
                        book={book}
                        session={session}
                        open={openRecord}
                      />
                    ) : (
                      <RecordsTable
                        navigate={navigate}
                        kind={activeKind}
                        showAll={showAll}
                        add={add}
                        records={rows}
                        count={count}
                        book={book}
                        session={session}
                        open={openRecord}
                      />
                    )}
                  >
                    {activeKind === "documents" && session.carrierFilesEnabled && (
                      <CarrierFiles
                        key={session.actor.tenantId}
                        session={session}
                        policies={book.policies}
                        changes={navigate}
                        reconcile={(hash) => navigate("documents/reconcile/file/" + hash)}
                      />
                    )}
                    {newRecord}
                  </HistoryList>
                )}
                {activeKind && !paged && activeKind !== "certificatetemplates" && (
                  <AccountHistory
                    accountId={isHistoryKind(activeKind) ? accountId : null}
                  >
                    <div className="agency-table-toolbar">
                      <PortalStatusTabs
                        kind={activeKind}
                        book={book}
                        accountId={accountId}
                        statusOf={(r) => statusOf(r, session.timeZone)}
                        value={status}
                        onChange={setStatus}
                      />
                      <label className="agency-search">
                        <Search size={17} />
                        <input
                          aria-label={`Search ${titles[activeKind].toLowerCase()}`}
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                          placeholder={directory ? "Client, contact, policy or date" : `Search ${titles[activeKind].toLowerCase()}…`}
                        />
                      </label>
                      <select
                        aria-label="Filter by status"
                        value={status}
                        onChange={(e) => setStatus(e.target.value)}
                      >
                        <option value="all">All active records</option>
                        <option value="archived">Archived records</option>
                        {[
                          ...new Set(
                            (book[activeKind] || [])
                              .map((record) =>
                                statusOf(record, session.timeZone),
                              )
                              .filter(Boolean),
                          ),
                        ]
                          .sort()
                          .map((value) => (
                            <option key={value} value={value}>
                              {human(value)}
                            </option>
                          ))}
                      </select>
                      <div className="agency-toolbar-spacer" />
                      {dates.toggle}
                      <button
                        aria-label="Export view"
                        title="Export view"
                        className={directory ? "agency-button quiet account-export" : "agency-button quiet"}
                        disabled={Boolean(dates.hint && !records.length)}
                        onClick={() => downloadCsv(records, book, dates.controls ? dates.terms : undefined)}
                      >
                        <ArrowDownToLine size={15} />
                        {!directory && "Export view"}
                      </button>
                      {newRecord}
                    </div>
                    {dates.controls}
                    {mentions && mentions.ids.size > 0 && (
                      <p className="agency-history-status">
                        Includes accounts whose notes, email or files mention
                        this
                        {mentions.partial && ", from the newest matches only"}.
                      </p>
                    )}
                    {directory && dates.hint && !records.length ? null : directory ? (
                      <AccountDirectory
                        position={directoryPosition}
                        showAll={dates.showAll}
                        importClients={
                          ["admin", "manager"].includes(session.actor.role)
                            ? openImport
                            : undefined
                        }
                        addClient={
                          add ? () => setIntent({ kind: "accounts" }) : undefined
                        }
                        terms={dates.terms}
                        saved={saved}
                        records={records}
                        book={book}
                        session={session}
                        open={openRecord}
                      />
                    ) : (
                      <RecordsTable
                        navigate={navigate}
                        kind={activeKind}
                        showAll={showAll}
                        add={add}
                        records={records}
                        book={book}
                        session={session}
                        open={openRecord}
                      />
                    )}
                  </AccountHistory>
                )}
              </>
            )}
          </main>
          {!activeApp && (
            <footer className="agency-workspace-footer">
              <span>
                OpenAMS · Agency workspace
              </span>
              <span>Every save has a history.</span>
            </footer>
          )}
        </div>
        {selected && (
          <RecordDetail
            key={`${selected.kind}:${selected.id}`}
            navigate={navigate}
            drawer={view === "accounts" && Boolean(account)}
            record={selected}
            book={book}
            session={session}
            backToTask={sourceTask ? () => openRecord(sourceTask) : undefined}
            close={() => sourceTask ? openRecord(sourceTask) : setSelected(null)}
            edit={setIntent}
            certificate={setCertificate}
            saved={saved}
            open={openRecord}
          />
        )}
        {statementImport && (
          <StatementImport
            timeZone={session.timeZone}
            close={() => setStatementImport(false)}
            saved={saved}
          />
        )}
        {importing && (
          <ImportDialog
            key={session.actor.tenantId}
            book={bookReady ? book : null}
            loading={loading}
            refreshError={error}
            session={session}
            close={() => setImporting(false)}
            done={() => void refresh(undefined, true)}
            saved={saved}
          />
        )}
        {payment && (
          <PaymentDialog
            start={payment}
            book={book}
            session={session}
            saved={saved}
            close={() => setPayment(null)}
          />
        )}
        {transferring && (
          <TransferDialog
            book={book}
            session={session}
            saved={saved}
            close={() => setTransferring(false)}
          />
        )}
        {intent && (
          <AgencyEditor
            key={`${intent.kind}:${intent.record?.id || "new"}:${intent.action || "edit"}`}
            intent={intent}
            book={book}
            session={session}
            close={() => setIntent(null)}
            saved={(records) => {
              saved(records);
              // A reissue goes straight on to the new certificate.
              const next =
                intent.action === "certificate.reissue" &&
                records.find((r) => r.kind === "certificates" && r.id !== intent.record?.id);
              if (next) {
                setSelected(null);
                setCertificate({ record: next as Certificate });
              }
            }}
            refresh={refresh}
            openAccount={(id) => navigate(`accounts/${id}`)}
          />
        )}
        {/* A request from the client portal opens this before the agency's records load. */}
        {certificate && book.accounts && (
          <CertificateBuilder
            start={certificate}
            book={book}
            session={session}
            saved={saved}
            refresh={(loaded) => {
              // It stays open while the records are read, so there is nothing to ask.
              const ask = leaveSheet.current;
              leaveSheet.current = null;
              const done = refresh(loaded);
              leaveSheet.current = ask;
              return done;
            }}
            close={() => setCertificate(null)}
            navigate={navigate}
            recordOnly={({ accountId, ...initial }) => {
              setCertificate(null);
              openEditor({
                kind: "certificates",
                accountId: accountId || undefined,
                initial,
              });
            }}
            leaveSheet={leaveSheet}
          />
        )}
      </div>
      {resetDemo && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value && !demoBusy) setResetDemo(false);
          }}
        >
          <DialogContent className="agency-dialog">
            <DialogHeader>
              <DialogTitle>Start a fresh demo?</DialogTitle>
              <DialogDescription>
                {publicDemo
                  ? "Everything you changed in this demo will be deleted, and you'll get a fresh copy of the fictional agency."
                  : "A new fictional agency will replace the current demo view for local demo sessions. Your working agency stays untouched. Earlier demo records remain on this computer."}
              </DialogDescription>
            </DialogHeader>
            <div className="agency-demo-actions">
              <button
                className="agency-button primary"
                disabled={demoBusy}
                onClick={() =>
                  leaveThen(leaveSheet, () => void (publicDemo ? openSandbox() : startDemo(true)))
                }
              >
                {demoBusy ? "Preparing…" : "Start fresh demo"}
              </button>
              <button
                className="agency-button"
                disabled={demoBusy}
                onClick={() => setResetDemo(false)}
              >
                Keep current demo
              </button>
            </div>
            {demoError && <p role="alert">{demoError}</p>}
          </DialogContent>
        </Dialog>
      )}
      </KeptLists>
      </HistoryProvider>
      </TaskUploadProvider>
    </WorkspaceProviders>
  );
}
/** Shown while the fictional local demo agency is open. */
function DemoBanner({
  exit,
  restart,
  busy,
  link,
  publicDemo,
}: {
  exit?: () => void;
  restart: () => void;
  busy: boolean;
  link?: { url: string; label: string } | null;
  publicDemo?: boolean;
}) {
  return (
    <div
      className={`agency-demo-banner${publicDemo ? " public" : ""}`}
      role={publicDemo ? "status" : undefined}
    >
      <span>
        <CirclePlay size={15} />
        <span>
          <strong>Demo agency</strong> · Fictional records
          {publicDemo && (
            <>
              {" "}
              · A private copy for you; please don&apos;t enter real client
              information
            </>
          )}
        </span>
      </span>
      <div>
        <button onClick={restart} disabled={busy}>
          <RotateCcw size={13} /> Fresh demo
        </button>
        {exit && (
          <button onClick={exit} disabled={busy}>
            Leave demo <ArrowRight size={13} />
          </button>
        )}
        {link && (
          <a className="agency-demo-link" href={link.url}>
            {link.label} <ArrowRight size={13} />
          </a>
        )}
      </div>
    </div>
  );
}
function Badge({ value }: { value: string }) {
  return (
    <span
      className={`agency-badge ${["active", "done", "completed", "issued", "reconciled", "renewed", "won"].includes(value) ? "green" : ["waiting", "review", "notice", "overdue", "exception", "cancelled", "lost"].includes(value) ? "amber" : ""}`}
    >
      {human(value || "Recorded")}
    </span>
  );
}
function AccountHeader({
  account,
  book,
  session,
  local,
  edit,
  back,
}: {
  account: AmsRecord;
  book: Book;
  session: AgencySession;
  local: boolean;
  edit: () => void;
  back: () => void;
}) {
  const data = account.data as AmsRecord<"accounts">["data"];
  const policies = (book.policies || []).filter((record) =>
    sameAccount(book, recordAccount(record), account.id),
  );
  const manager = session.members.find(
    (member) => member.id === data.serviceOwnerId,
  );
  return (
    <>
      <button className="agency-back" onClick={back}>
        <ArrowLeft size={15} />
        All accounts
      </button>
      <div className="agency-account-hero">
        <span className="agency-account-symbol">
          <Building2 size={28} />
        </span>
        <div>
          <div className="agency-inline">
            <h1>{data.name}</h1>
            <Badge value={data.status} />
          </div>
          <p>
            {data.industry || data.legalName || "Commercial account"}
            {data.address.city
              ? ` · ${data.address.city}, ${data.address.state}`
              : ""}
          </p>
          <div className="agency-account-meta">
            {data.email && <a href={`mailto:${data.email}`}>{data.email}</a>}
            {data.phone && <PhoneLink number={data.phone} />}
            <span>{manager?.name || "Account manager unassigned"}</span>
          </div>
        </div>
        <div className="agency-toolbar-spacer" />
        {session.writableKinds.includes("accounts") && (
          <button className="agency-button" onClick={edit}>
            Edit account
          </button>
        )}
      </div>
      <div className="agency-account-facts">
        <span>
          <strong>{policies.length}</strong>Policy terms
        </span>
        <span>
          <strong>
            {money(
              sum(
                policies.filter(
                  (r) => statusOf(r, session?.timeZone) === "active",
                ),
                "premiumCents",
              ),
            )}
          </strong>
          Recorded active-term premium
        </span>
        <span>
          <strong>{data.source || "Agency created"}</strong>Source
        </span>
        <span>
          <strong>{dateLabel(account.createdAt)}</strong>Account created
        </span>
      </div>
    </>
  );
}
function HomeView({
  chosen,
  assignedOffice,
  book,
  session,
  open,
  navigate,
  create,
  saved,
}: {
  chosen: ReturnType<typeof useWorkTab>;
  assignedOffice: boolean;
  book: Book;
  session: AgencySession;
  open: (r: AmsRecord) => void;
  navigate: (v: string) => void;
  create: (i: EditIntent) => void;
  saved: (records: AmsRecord[]) => void;
}) {
  const date = today(session.timeZone);
  const dueChanges = (book.policychanges || []).filter((r) => {
    const change = r.data as AmsRecord<"policychanges">["data"];
    return change.status === "scheduled" && change.change.effectiveDate <= date;
  });
  const renewals = (book.renewals || []).filter(
    (r) => !isRenewalClosed(statusOf(r, session?.timeZone)),
  );
  // An open renewal already carries its review follow-up; list that work once.
  const reviewTasks = new Set(
    (renewals as AmsRecord<"renewals">[]).map(
      (r) => r.data.premiumReview?.taskId,
    ),
  );
  const tasks = (book.tasks || []).filter(
    (r) =>
      statusOf(r, session?.timeZone) !== "done" && !reviewTasks.has(r.id),
  );
  const overdue = tasks.filter((r) => String(dataOf(r).dueDate) < date);
  const owned = tasks.filter((r) => dataOf(r).ownerId === session.actor.userId);
  const service = (book.services || []).filter(
    (r) => statusOf(r, session?.timeZone) !== "completed",
  );
  return (
    <>
      <PortalHome
        chosen={chosen}
        book={book}
        session={session}
        open={open}
        navigate={navigate}
        create={create}
      />
      <PageHeader
        eyebrow={new Date()
          .toLocaleDateString("en-US", {
            weekday: "long",
            month: "long",
            day: "numeric",
          })
          .toUpperCase()}
        title="A little clarity for your day."
        description="Your relationships, your renewals, and the work that moves them forward."
      >
        {session.writableKinds.includes("tasks") && (
          <button
            className="agency-button primary"
            onClick={() =>
              create({
                kind: "tasks",
                initial: { ownerId: session.actor.userId },
              })
            }
          >
            <Plus size={16} />
            New task
          </button>
        )}
      </PageHeader>
      {!assignedOffice && !session.demo && !workspaceRecord(book) && (
        <div className="agency-setup-prompt">
          <Building2 size={20} />
          <div>
            <strong>Save your agency details.</strong>
            <p>
              {session.writableKinds.includes("workspace")
                ? "Set your agency name and calendar in Settings. Due dates and reminders follow that calendar."
                : "An agency administrator or manager sets the agency name and calendar in Settings."}
            </p>
          </div>
          <button
            className="agency-button"
            onClick={() => navigate("settings/calendar")}
          >
            Open settings <ArrowRight size={14} />
          </button>
        </div>
      )}
      {(session.carrierFilesEnabled || session.carrierAssignmentsEnabled) && (
        <ExceptionHome book={book} session={session} open={open} navigate={navigate} />
      )}
      {!!session.carrierKeysPaused && (
        <div className="agency-alert" role="alert">
          {session.carrierKeysPaused === 1
            ? "A carrier file key is paused and is refusing files."
            : `${session.carrierKeysPaused} carrier file keys are paused and are refusing files.`}{" "}
          Open Carrier files in Documents to see why and replace{" "}
          {session.carrierKeysPaused === 1 ? "it" : "them"}.
          <button onClick={() => navigate("documents")}>Open Documents</button>
        </div>
      )}
      {!!session.carrierChangesWaiting && (
        <div className="agency-alert" role="status">
          {session.carrierChangesWaiting === 1
            ? "1 carrier change file is waiting to be checked against the policies."
            : `${session.carrierChangesWaiting} carrier change files are waiting to be checked against the policies.`}{" "}
          <button onClick={() => navigate("documents/changes")}>
            Open Policy changes
          </button>
        </div>
      )}
      {!!session.carrierDocumentsWaiting && (
        <div className="agency-alert" role="status">
          {session.carrierDocumentsWaiting === 1
            ? "1 document from a carrier is waiting to be filed to its policy."
            : `${session.carrierDocumentsWaiting} documents from carriers are waiting to be filed to their policies.`}{" "}
          <button onClick={() => navigate("documents/changes")}>
            File documents
          </button>
        </div>
      )}
      <MyServiceReviews book={book} session={session} navigate={navigate} />
      <MyBindingReviews book={book} session={session} navigate={navigate} />
      <MyMarketFollowUps book={book} session={session} navigate={navigate} />
      <ReminderQueue book={book} session={session} saved={saved} open={open} />
      {dueChanges.length > 0 && (
        <div className="agency-alert" role="status">
          {dueChanges.length} scheduled endorsement
          {dueChanges.length === 1 ? " is" : "s are"} due for review and
          application.
          <button onClick={() => navigate("policychanges")}>
            Review scheduled changes
          </button>
        </div>
      )}
      <div className="agency-metrics">
        {[
          {
            name: "Open renewals",
            count: renewals.length,
            detail: "Relationships to move forward",
            view: "renewals",
          },
          {
            name: "Tasks assigned to you",
            count: owned.length,
            detail: `${overdue.filter((r) => dataOf(r).ownerId === session.actor.userId).length} past due`,
            view: "tasks",
          },
          {
            name: "Service requests",
            count: service.length,
            detail: "Open across your agency",
            view: "services",
          },
          {
            name: "Accounts",
            count:
              book.accounts?.filter(
                (record) =>
                  !(record as AmsRecord<"accounts">).data.consolidation,
              ).length || 0,
            detail: "One connected book of business",
            view: "accounts",
          },
        ].map((metric) => (
          <button key={metric.name} onClick={() => navigate(metric.view)}>
            <span>
              {metric.name}
              <ArrowRight size={15} />
            </span>
            <strong>{metric.count}</strong>
            <small>{metric.detail}</small>
          </button>
        ))}
      </div>
      <div className="agency-home-columns">
        <section className="agency-panel">
          <div className="agency-section-heading">
            <h2>
              Needs your attention <span>{overdue.length}</span>
            </h2>
            <button onClick={() => navigate("tasks")}>
              All tasks
              <ArrowRight size={14} />
            </button>
          </div>
          {tasks.length ? (
            <div className="agency-work-list">
              {[...tasks]
                .sort((a, b) =>
                  String(dataOf(a).dueDate).localeCompare(
                    String(dataOf(b).dueDate),
                  ),
                )
                .slice(0, 8)
                .map((record) => (
                  <button key={record.id} onClick={() => open(record)}>
                    <span className="agency-task-circle" />
                    <div>
                      <strong>{recordTitle(record)}</strong>
                      <small>
                        {accountName(book, recordAccount(record)) ||
                          "Agency task"}
                      </small>
                    </div>
                    <span
                      className={
                        String(dataOf(record).dueDate) < date
                          ? "agency-overdue"
                          : ""
                      }
                    >
                      {dateLabel(dataOf(record).dueDate)}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
            </div>
          ) : (
            <Empty
              title="A clear starting point"
              detail="Add your first task, assign an owner, and give it a due date."
            />
          )}
        </section>
        <section className="agency-panel">
          <div className="agency-section-heading">
            <h2>Renewals in motion</h2>
            <button onClick={() => navigate("renewals")}>
              View all
              <ArrowRight size={14} />
            </button>
          </div>
          {renewals.length ? (
            <div className="agency-work-list">
              {[...renewals]
                .sort((a, b) =>
                  String(dataOf(a).expirationDate).localeCompare(
                    String(dataOf(b).expirationDate),
                  ),
                )
                .slice(0, 6)
                .map((record) => (
                  <button key={record.id} onClick={() => open(record)}>
                    <span className="agency-mini-icon">
                      <RefreshCw size={17} />
                    </span>
                    <div>
                      <strong>{recordTitle(record)}</strong>
                      <small>
                        {String(
                          dataOf(record).nextAction || "Add a next action",
                        )}
                      </small>
                    </div>
                    <Badge value={statusOf(record, session?.timeZone)} />
                  </button>
                ))}
            </div>
          ) : (
            <Empty
              title="Make room for proactive renewals"
              detail="Create policy terms, then open a renewal case with an owner and a next step."
            />
          )}
        </section>
      </div>
      <div className="agency-get-started">
        <span className="agency-mini-icon">
          <UsersRound size={22} />
        </span>
        <div>
          <h2>Your client relationship starts here.</h2>
          <p>
            Bring together contacts, exposures, policy terms, service work, and
            documents.
          </p>
        </div>
        <button
          className="agency-button"
          onClick={() =>
            session.writableKinds.includes("accounts")
              ? create({ kind: "accounts" })
              : navigate("accounts")
          }
        >
          {session.writableKinds.includes("accounts")
            ? "Add an account"
            : "View accounts"}
          <ArrowRight size={15} />
        </button>
      </div>
    </>
  );
}
function Empty({ title, detail }: { title: string; detail: ReactNode }) {
  return (
    <div className="agency-empty">
      <FolderOpen size={27} />
      <h3>{title}</h3>
      <p>{detail}</p>
    </div>
  );
}
function RecordsTable({
  navigate,
  kind,
  records,
  count,
  showAll,
  add,
  book,
  session,
  open,
}: {
  navigate: (view: string) => void;
  kind: AmsKind;
  records: AmsRecord[];
  /** Says what the rows are when they are not every match. */
  count?: string;
  /** Takes off the search and status that are hiding records. */
  showAll?: () => void;
  /** The button that adds one, by name. */
  add?: string;
  book: Book;
  session: AgencySession;
  open: (record: AmsRecord) => void;
}) {
  const finance = financeKinds.includes(kind);
  const rows = useRowWindow(records);
  const day = today(session.timeZone);
  return (
    <section className="agency-records">
      <div className="agency-table-count">
        {count ??
          `${records.length} ${records.length === 1 ? singular[kind] : titles[kind].toLowerCase()}`}
      </div>
      {records.length ? (
        <div className="agency-table-scroll">
          <table>
            <thead>
              <tr>
                <th>
                  {kind === "accounts"
                    ? "Account"
                    : kind === "policies"
                      ? "Policy / line"
                      : titles[kind]}
                </th>
                {kind !== "accounts" && <th>Account</th>}
                <th>
                  {kind === "accounts"
                    ? "Account manager"
                    : finance
                      ? "Amount"
                      : kind === "policies"
                        ? "Carrier"
                        : "Owner / detail"}
                </th>
                <th>
                  {kind === "policies"
                    ? "Term"
                    : kind === "renewals"
                      ? "Expiration"
                      : kind === "tasks" || kind === "services"
                        ? "Due"
                        : kind === "claims"
                          ? "Follow up"
                          : "Date"}
                </th>
                <th>Status</th>
                <th>
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.shown.map((record) => {
                const d = dataOf(record);
                const due = workDue(record);
                const account = findAccount(book, recordAccount(record));
                const owner = session.members.find(
                  (member) =>
                    member.id ===
                    (d.ownerId || d.serviceOwnerId || d.producerId),
                );
                const amount =
                  kind === "invoices"
                    ? (d.type === "return" ? -1 : 1) *
                      (d.lines as { amountCents: number }[]).reduce(
                        (s, l) => s + l.amountCents,
                        0,
                      )
                    : kind === "statements"
                      ? (d.rows as { commissionCents: number }[]).reduce(
                          (total, row) => total + row.commissionCents,
                          0,
                        )
                      : kind === "commissions"
                        ? Number(d.expectedCents)
                        : kind === "payments"
                          ? paymentTrust(d as AmsRecord<"payments">["data"])
                          : kind === "journals"
                            ? (d.entries as { debitCents: number }[]).reduce(
                                (s, e) => s + e.debitCents,
                                0,
                              )
                            : 0;
                return (
                  <tr key={record.id}>
                    <td>
                      <button
                        className="agency-record-link"
                        onClick={() => open(record)}
                      >
                        {kind === "accounts" && (
                          <span className="agency-avatar">
                            {recordTitle(record).slice(0, 2).toUpperCase()}
                          </span>
                        )}
                        <span>
                          <strong>{recordTitle(record)}</strong>
                          <small>
                            {String(
                              (kind === "claims" && claimLabel(record as AmsRecord<"claims">)) ||
                                d.line ||
                                d.industry ||
                                d.nextAction ||
                                (kind === "invoices"
                                  ? d.type === "return"
                                    ? "Return"
                                    : ""
                                  : kind === "payments"
                                    ? human(String(d.kind))
                                    : d.type) ||
                                d.category ||
                                (kind === "notes" ? d.category : "") ||
                                "",
                            )}
                          </small>
                        </span>
                      </button>
                    </td>
                    {kind !== "accounts" && (
                      <td>
                        {account ? (
                          <button
                            className="agency-text-link"
                            onClick={() => open(account)}
                          >
                            {recordTitle(account)}
                            {account.archivedAt && (
                              <small>Archived account</small>
                            )}
                          </button>
                        ) : (
                          "Agency"
                        )}
                      </td>
                    )}
                    <td>
                      {finance
                        ? money(amount)
                        : kind === "policies"
                          ? String(d.carrier)
                          : owner?.name ||
                            (kind === "documents"
                              ? `${(Number(d.bytes) / 1024).toFixed(0)} KB`
                              : d.email
                                ? String(d.email)
                                : "Unassigned")}
                    </td>
                    <td>
                      {kind === "policies" ? (
                        <>
                          <span>{dateLabel(d.effectiveDate)}</span>
                          <small>to {dateLabel(d.expirationDate)}</small>
                        </>
                      ) : due ? (
                        <DueDate date={due} day={day} />
                      ) : kind === "claims" ? (
                        "No date"
                      ) : (
                        dateLabel(listDate(record))
                      )}
                      {kind === "claims" && (
                        <small>Loss {dateLabel(d.dateOfLoss)}</small>
                      )}
                    </td>
                    <td>
                      <Badge value={statusOf(record, session?.timeZone)} />
                    </td>
                    <td>
                      <button
                        className="agency-icon-button"
                        onClick={() => open(record)}
                        aria-label={`Open ${recordTitle(record)}`}
                      >
                        <ChevronRight size={16} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.more}
        </div>
      ) : showAll ? (
        <Empty
          title={`No matching ${kind === "journals" ? "ledger entries" : titles[kind].toLowerCase()}`}
          detail={
            <button
              type="button"
              className="account-text-button"
              onClick={showAll}
            >
              Show all
            </button>
          }
        />
      ) : (
        <Empty
          title={`No ${kind === "journals" ? "ledger entries" : titles[kind].toLowerCase()} here yet`}
          detail={kind === "policychanges"
            ? session.writableKinds.includes("policies")
              ? <>To schedule an endorsement, open an active or scheduled policy in{" "}
                  <button type="button" className="account-text-button" onClick={() => navigate("policies")}>
                    Policy terms
                  </button>{" "}and choose Record endorsement.</>
              : "Ask a teammate with policy editing access to schedule an endorsement on the issued term."
            : add
              ? `Add the first one with ${add}.`
              : kind === "payments"
                ? "Record a payment on a posted invoice and it shows here."
                : kind === "journals"
                  ? "Posting an invoice or recording a payment adds its entries here."
                  : "Nothing has been added yet."}
        />
      )}
    </section>
  );
}
function recordActions(
  record: AmsRecord,
  session: AgencySession,
): AmsCommand["action"][] {
  // These are only ever archived by voiding or correcting what they belong to. They
  // are added again, not restored.
  if (record.archivedAt)
    return ["policies", "invoices", "commissions"].includes(record.kind)
      ? []
      : ["restore"];
  const status = statusOf(record, session?.timeZone);
  switch (record.kind) {
    case "policies": {
      const policy = record as AmsRecord<"policies">;
      const fixes: AmsCommand["action"][] = [
        ...(policy.data.status === "draft" ? [] : ["policy.correct" as const]),
        ...(["admin", "manager"].includes(session.actor.role)
          ? ["policy.void" as const]
          : []),
      ];
      if (policy.data.status === "draft") return ["policy.issue", ...fixes];
      if (policy.data.status === "cancelled")
        return ["policy.reinstate", "policy.returnPremium", ...fixes];
      const notice: AmsCommand["action"] = policy.data.nonrenewal
        ? "policy.withdrawNonrenewal"
        : "policy.nonrenew";
      return status === "active" || status === "scheduled"
        ? ["policy.endorse", "policy.renew", "policy.cancel", notice, ...fixes]
        : ["policy.renew", notice, ...fixes];
    }
    case "policychanges":
      return status === "scheduled"
        ? ["policyChange.apply", "policyChange.review", "policyChange.withdraw"]
        : [];
    case "renewals":
      return isRenewalClosed(status) || dataOf(record).marketing
        ? []
        : ["renewal.close"];
    case "tasks":
      return status === "done" && dataOf(record).nextTaskId
        ? []
        : [status === "done" ? "task.reopen" : "task.complete"];
    case "services":
      return status === "completed" ? [] : ["service.complete"];
    case "certificates":
      return status === "issued"
        ? ["certificate.void"]
        : status === "void"
          ? []
          : ["certificate.issue"];
    case "invoices":
      return status === "draft"
        ? ["invoice.post", "invoice.void"]
        : status === "posted"
          ? ["payment.record", "invoice.allocate", "invoice.void"]
          : [];
    case "payments":
      return status === "posted" && !dataOf(record).reversedPaymentId
        ? ["payment.reverse"]
        : [];
    case "commissions":
      return status === "reconciled"
        ? [
            "commission.allocate",
            "commission.adjust",
            ...(dataOf(record).differenceCents
              ? ["commission.settle" as const]
              : []),
          ]
        : [
            "commission.receive",
            "commission.settle",
            "commission.allocate",
            "commission.adjust",
          ];
    case "journals":
      return ["commissions", "statements"].includes(
        String(dataOf(record).sourceKind),
      ) &&
        !dataOf(record).reversalOf
        ? ["journal.reverseCommission"]
        : [];
    default:
      return [];
  }
}
/** Amounts that say nothing until there is one. */
const quietZeros = [
  "differenceCents",
  "producerPaidCents",
  "producerShareBps",
  "taxPaidCents",
  "transferredCents",
];
function editable(record: AmsRecord, session: AgencySession) {
  if (record.archivedAt) return false;
  const status = statusOf(record, session?.timeZone);
  return (
    ![
      "workspace",
      "notes",
      "documents",
      "payments",
      "journals",
      "statements",
      "producerpay",
      "accounting",
      "policychanges",
      "reminders",
      "correspondence",
    ].includes(record.kind) &&
    !(record.kind === "policies" && status !== "draft") &&
    !(record.kind === "invoices" && status !== "draft") &&
    !(record.kind === "certificates" && ["issued", "void"].includes(status)) &&
    !(record.kind === "renewals" && isRenewalClosed(status)) &&
    !(record.kind === "tasks" && status === "done") &&
    !(record.kind === "services" && status === "completed") &&
    !(
      record.kind === "commissions" &&
      (Number(dataOf(record).receivedCents) !== 0 ||
        dataOf(record).hasReceipts === true)
    )
  );
}
function RecordDetail({
  backToTask,
  navigate,
  drawer = false,
  record,
  book,
  session,
  close,
  edit,
  certificate,
  saved,
  open,
}: {
  navigate: (path: string) => void;
  drawer?: boolean;
  backToTask?: () => void;
  record: AmsRecord;
  book: Book;
  session: AgencySession;
  close: () => void;
  edit: (intent: EditIntent) => void;
  certificate: (start: CertificateStart) => void;
  saved: (records: AmsRecord[]) => void;
  open: (record: AmsRecord) => void;
}) {
  // Names the files and messages this record links to.
  const history = useAccountHistory(recordAccount(record));
  const [email, setEmail] = useState<EmailStart | null>(null);
  const relatedAccount = findAccount(
    book,
    canonicalAccountId(book, recordAccount(record)),
  );
  const archivedAccount =
    record.kind !== "accounts" && relatedAccount?.archivedAt;
  const task = record.kind === "tasks" ? (record as AmsRecord<"tasks">).data : undefined;
  const reviewTask = task?.renewalReview ? task : undefined;
  const tracked = record.kind === "services" && !!dataOf(record).postBind;
  const downloadDeal =
    record.kind === "policies" &&
    (book.opportunities as AmsRecord<"opportunities">[] | undefined)?.find(
      (r) => !r.archivedAt && r.data.binding?.download?.policyId === record.id,
    );
  const link = downloadDeal && downloadDeal.data.binding?.download;
  const issueHeld =
    link &&
    (link.status !== "cleared" ||
      link.policyVersion !== record.version ||
      downloadDeal.data.binding?.applicant !==
        (relatedAccount?.data.legalName || relatedAccount?.data.name));
  const emailAbout: EmailStart | null =
    !session.outgoingMailEnabled || !relatedAccount || archivedAccount || record.archivedAt
      ? null
      : record.kind === "policies"
        ? { policyId: record.id }
        : record.kind === "documents"
          ? { documentId: record.id, policyId: (record as AmsRecord<"documents">).data.policyId ?? undefined }
          : record.kind === "correspondence"
            ? { replyTo: record as AmsRecord<"correspondence"> }
            : record.kind === "contacts" && (record as AmsRecord<"contacts">).data.email
              ? { to: (record as AmsRecord<"contacts">).data.email }
              : null;
  const renewalOrigin =
    record.kind === "policies" &&
    (book.renewals as AmsRecord<"renewals">[] | undefined)?.find(
      (r) =>
        !r.archivedAt && r.data.marketing?.some((m) => m.draftId === record.id),
    );
  const writable =
    session.writableKinds.includes(record.kind) && !archivedAccount && !tracked && !reviewTask;
  const d = dataOf(record);
  const day = today(session.timeZone);
  // What is still owed on it, so its date can say how late it is.
  const due =
    record.kind === "renewals"
      ? !record.archivedAt && !isRenewalClosed(String(d.stage))
        ? d.followUpDate
        : null
      : workDue(record);
  const following =
    record.kind === "policies" && !record.archivedAt
      ? followingTerms(book, record as AmsRecord<"policies">)
      : [];
  const actions = writable
    ? recordActions(record, session).filter(
        (action) =>
          (action !== "policy.issue" || !issueHeld) &&
          (action !== "policy.renew" ||
            !isFollowed(record as AmsRecord<"policies">, following)) &&
          (action !== "restore" ||
            ["admin", "manager"].includes(session.actor.role)) &&
          (action !== "journal.reverseCommission" ||
            !(book.journals || []).some(
              (j) => dataOf(j).reversalOf === record.id,
            )),
      )
    : [];
  const policy =
    record.kind === "policies" ? (record as AmsRecord<"policies">) : undefined;
  const covered = policy
    ? listedItems(
        policy.data.exposureIds,
        (book.exposures || []) as AmsRecord<"exposures">[],
      )
    : [];
  // The share a producer earns here, from their rate unless one was set.
  const share =
    record.kind === "commissions" || record.kind === "invoices"
      ? shareOf(book, record as AmsRecord<"commissions"> | AmsRecord<"invoices">)
      : undefined;
  const shown = Object.entries(
    share
      ? { ...d, producerId: share.producerId, producerShareBps: share.shareBps }
      : d,
  ).filter(
    ([key, value]) =>
      record.kind !== "correspondence" &&
      !(record.kind === "tasks" && key === "documentIds") &&
      ![
        "rows",
        "storageKey",
        "sha256",
        "policySnapshots",
        "postBind",
        "marketing",
        "findings",
        "premiumReview",
        "renewalReview",
        "reinstatements",
        "preparation",
        "baseVersion",
        "hasReceipts",
        "leadIds",
        "quoteLeadIds",
        "completedBy",
        "followUp",
        "reminderGeneration",
        "previousTaskId",
        "nextTaskId",
        "queueKey",
        "issuedBy",
        "deliveries",
        "serviceId",
        "previousCertificateId",
        "reissueReason",
        "movement",
        "movementId",
        "rowId",
        "producerShareFixed",
        // Shown as what the policy covers.
        ...(record.kind === "policies"
          ? ["coverages", "exposureIds", "interests", "forms"]
          : []),
      ].includes(key) &&
      value !== null &&
      value !== "" &&
      !(value === 0 && quietZeros.includes(key)) &&
      (!Array.isArray(value) || value.length),
  );
  // A follow-up task leads back to the record that opened it.
  const opportunity =
    record.kind === "tasks"
      ? ((book.opportunities || []) as AmsRecord<"opportunities">[]).find(
          (item) => item.data.followUpTaskId === record.id,
        )
      : undefined;
  const formSubmission =
    record.kind === "tasks"
      ? ((book.formsubmissions || []) as AmsRecord<"formsubmissions">[]).find(
          (item) => item.data.taskId === record.id,
        )
      : undefined;
  const rareAction = (action: string) =>
    record.kind === "policies" && ["policy.void", "policy.cancel", "policy.nonrenew", "policy.correct", "policy.reinstate", "policy.returnPremium"].includes(action);
  const actionButton = (action: (typeof actions)[number]) => (
            <button
              key={action}
              className={`agency-button ${["policy.issue", "task.complete", "invoice.post", "certificate.issue"].includes(action) ? "primary" : ""}`}
              onClick={() =>
                edit({
                  kind: record.kind,
                  record,
                  action,
                  accountId:
                    canonicalAccountId(book, recordAccount(record)) ||
                    undefined,
                  ...(action === "policyChange.review"
                    ? {
                        initial: {
                          policyVersion: book.policies?.find(
                            (p) => p.id === d.policyId,
                          )?.version,
                        },
                      }
                    : action === "commission.settle"
                      ? { initial: { accepted: d.status !== "reconciled" } }
                      : {}),
                })
              }
            >
              {actionLabel(action, {
                accepted: d.status !== "reconciled",
              })}
            </button>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        data-brand="openams"
        className={`agency-dialog agency-detail${drawer ? " account-record-drawer" : ""}`}
      >
        <DialogHeader>
          {backToTask && <button className="account-text-button" onClick={backToTask}>← Back to task</button>}
          <DialogTitle>{recordTitle(record)}</DialogTitle>
          <DialogDescription>
            {titles[record.kind]} · Revision {record.revision} · Updated{" "}
            {dateLabel(record.updatedAt)}
          </DialogDescription>
        </DialogHeader>
        {archivedAccount && (
          <p className="agency-form-note">
            This account is archived. Restore it from Accounts before changing
            its records. Saved history and documents remain available.
          </p>
        )}
        {record.kind === "policies" && record.archivedAt && (
          <p className="agency-form-note">
            Voided {dateLabel(record.archivedAt)} as entered in error. It is not
            in your book or reports. The reason is in the change history.
          </p>
        )}
        {downloadDeal && !archivedAccount && (
          <p className="agency-form-note">
            {issueHeld && d.status === "draft"
              ? "Issuance is on hold until a manager clears this policy revision."
              : link && link.status === "held"
                ? "Carrier download on hold."
                : "Carrier download review on file."}{" "}
            {session.carrierFilesEnabled && (
              <button
                className="account-text-button"
                type="button"
                onClick={() =>
                  navigate("documents/reconcile/" + downloadDeal.id)
                }
              >
                Open download review
              </button>
            )}
          </p>
        )}
        {record.kind === "payments" && !!d.movement && (
          <p className="agency-form-note">
            Part {(record as AmsRecord<"payments">).data.movement!.part} of{" "}
            {(record as AmsRecord<"payments">).data.movement!.parts} of one{" "}
            {money(
              Math.abs(
                (record as AmsRecord<"payments">).data.movement!.netCents,
              ),
            )}{" "}
            bank movement. Reversing it takes back every part.
          </p>
        )}
        {record.kind === "invoices" && d.status === "posted" && (
          <p className="agency-form-note">
            {leftToSettle(record as AmsRecord<"invoices">)}
          </p>
        )}
        <PortalRenewalStepper record={record} />
        {record.kind === "renewals" &&
          !archivedAccount &&
          !record.archivedAt && (
            <button
              className="agency-button primary"
              onClick={() => navigate(marketingPath(record.id))}
            >
              Renewal marketing
            </button>
          )}
        {opportunity && (
          <p className="agency-form-note">
            {opportunity.data.followUp?.mode === "do_not_contact"
              ? "Do not contact for this opportunity."
              : "Follow-up for a lost opportunity."}{" "}
            <button type="button" className="account-text-button" onClick={() => open(opportunity)}>
              Open opportunity
            </button>
          </p>
        )}
        {formSubmission && (
          <p className="agency-form-note">
            A client sent this through the form “{formSubmission.data.formName}
            ”.{" "}
            <a
              href={`#forms/submissions/${formSubmission.id}`}
              onClick={(event) => {
                // Through the same history path as every other move in the workspace.
                event.preventDefault();
                close();
                go(`forms/submissions/${formSubmission.id}`);
              }}
            >
              Read the submission
            </a>
          </p>
        )}
        {email && relatedAccount && (
          <AccountHistory accountId={relatedAccount.id}>
          <EmailComposer
            start={email}
            account={relatedAccount}
            book={book}
            session={session}
            saved={saved}
            close={() => setEmail(null)}
          />
          </AccountHistory>
        )}
        {record.kind === "policies" && Boolean(d.cancellationDate || d.nonrenewal) && (
          <p className="agency-form-note">
            {d.cancellationDate
              ? `Cancellation recorded for ${dateLabel(d.cancellationDate)}. `
              : ""}
            {d.nonrenewal
              ? "A nonrenewal notice is on file; current term dates still apply."
              : ""}
          </p>
        )}
        {record.kind === "policies" && !record.archivedAt && (
          <PolicyRenewal
            policy={record as AmsRecord<"policies">}
            book={book}
            day={today(session.timeZone)}
            navigate={navigate}
          />
        )}
        {following.map((next) => (
          <p className="agency-form-note" key={next.id}>
            {next.data.status === "draft"
              ? "The next term is a draft"
              : "The next term is on file"}
            , starting {dateLabel(next.data.effectiveDate)}.{" "}
            <button
              type="button"
              className="account-text-button"
              onClick={() => open(next)}
            >
              Open next term
            </button>
          </p>
        ))}
        {record.kind === "policies" && (
          <PolicyHistory policy={record as AmsRecord<"policies">} />
        )}
        {reviewTask?.renewalId && (
          <button className="agency-button primary"
            onClick={() => navigate(marketingPath(reviewTask.renewalId!, reviewTask.policyId ?? undefined))}>
            Open renewal review
          </button>
        )}
        {task && (
          <dl className="task-summary">
            <div>
              <dt>Account</dt>
              <dd>
                {relatedAccount ? (
                  <ClientLine account={relatedAccount} book={book} open={open} />
                ) : (
                  "Agency task"
                )}
              </dd>
            </div>
            <div><dt>Due date</dt><dd>{due ? <DueDay date={String(due)} day={day} /> : dateLabel(task.dueDate)}</dd></div>
            <div><dt>Owner</dt><dd>{session.members.find(m => m.id === task.ownerId)?.name || "Unassigned"}</dd></div>
            <div><dt>Status</dt><dd>{human(task.status)}</dd></div>
          </dl>
        )}
        {record.kind === "tasks" && session.readableKinds.includes("documents") && (
          !history.ready ? (
            <HistoryStatus history={history} />
          ) : (
            <TaskFiles
              task={record as AmsRecord<"tasks">}
              book={book}
              accountId={relatedAccount?.id}
              readOnly={Boolean(archivedAccount || reviewTask)}
              session={session}
              open={open}
              saved={saved}
            />
          )
        )}
        {record.kind === "tasks" && !reviewTask && (
          <TaskFollowUp
            key={record.id}
            task={record as AmsRecord<"tasks">}
            session={session}
            readOnly={Boolean(archivedAccount)}
            saved={saved}
          />
        )}
        {record.kind === "correspondence" && !archivedAccount && !record.archivedAt &&
          session.writableKinds.includes("renewals") && (
            <div className="agency-detail-actions">
              <button className="agency-button" onClick={() => navigate("renewals/intake/mail/" + record.id)}>
                Route to renewal
              </button>
            </div>
          )}
        {record.kind === "correspondence" && (
          <CorrespondenceDetail
            record={record as AmsRecord<"correspondence">}
            book={book}
          />
        )}

        <div className="agency-detail-actions">
          {emailAbout && (
            <button className="agency-button" onClick={() => setEmail(emailAbout)}>
              {record.kind === "correspondence" ? "Reply" : "Write email"}
            </button>
          )}
          {renewalOrigin && !archivedAccount && (
            <button
              className="agency-button"
              onClick={() =>
                navigate(
                  marketingPath(renewalOrigin.id, String(d.previousPolicyId)),
                )
              }
            >
              Return to renewal marketing
            </button>
          )}
          {!archivedAccount &&
            !record.archivedAt &&
            (tracked ||
              (record.kind === "policies" && d.status !== "draft") ||
              (record.kind === "policychanges" && !!d.serviceId)) && (
              <button
                className="agency-button"
                onClick={() =>
                  navigate(
                    servicingPath(
                      record.kind === "policies"
                        ? record.id
                        : String(d.policyId),
                    ),
                  )
                }
              >
                Post-bind servicing
              </button>
            )}
          {writable &&
            record.kind === "services" &&
            d.type === "certificate" &&
            d.status !== "completed" && (
              <button
                className="agency-button"
                onClick={() =>
                  certificate({
                    accountId: String(d.accountId),
                    asked: String(d.description || ""),
                    initial: {
                      serviceId: record.id,
                      policyIds: d.policyId ? [String(d.policyId)] : [],
                    },
                  })
                }
              >
                Make the certificate
              </button>
            )}

          {writable &&
            record.kind === "certificates" &&
            !record.archivedAt &&
            ["requested", "review"].includes(String(d.status)) && (
              <button
                className="agency-button primary"
                onClick={() => certificate({ record: record as Certificate })}
              >
                Finish certificate
              </button>
            )}
          {record.kind === "certificates" &&
            typeof d.documentId === "string" && (
              <a
                className="agency-button"
                href={`/api/agency/documents/${d.documentId}/content`}
                download
              >
                Download certificate
              </a>
            )}
          {writable && editable(record, session) && (
            <button
              className="agency-button"
              onClick={() => edit({ kind: record.kind, record })}
            >
              Edit record
            </button>
          )}
          {actions.filter(action => !rareAction(action)).map(actionButton)}
          {actions.some(rareAction) && (
            <details className="policy-changes">
              <summary className="agency-button">Other policy actions</summary>
              <p>{String(d.number)} · Effective {dateLabel(d.effectiveDate)}</p>
              <div className="agency-detail-actions">{actions.filter(rareAction).map(actionButton)}</div>
            </details>
          )}
          {record.kind === "documents" && (
            <a
              className="agency-button primary"
              href={`/api/agency/documents/${record.id}/content`}
              download
            >
              <ArrowDownToLine size={16} />
              Download original
            </a>
          )}
          {record.kind === "documents" && d.mediaType === "image/heic" && (
            <a
              className="agency-button"
              href={`/api/agency/documents/${record.id}/content?as=jpeg`}
              download
            >
              <ArrowDownToLine size={16} />
              Download as JPEG
            </a>
          )}
          {writable &&
            [
              "accounts",
              "contacts",
              "exposures",
              "tasks",
              "services",
              "claims",
            ].includes(record.kind) &&
            ["admin", "manager"].includes(session.actor.role) &&
            !record.archivedAt && (
              <button
                className="agency-button quiet"
                onClick={() =>
                  edit({ kind: record.kind, record, action: "archive" })
                }
              >
                Archive
              </button>
            )}
        </div>
        <div className="agency-detail-body">
          {record.kind === "certificates" && (
            <CertificateServicing
              key={record.id}
              record={record as AmsRecord<"certificates">}
              book={book}
              session={session}
              saved={saved}
              edit={edit}
              open={open}
            />
          )}
          {record.kind === "statements" && (
            <StatementReview
              record={record as AmsRecord<"statements">}
              book={book}
              canWrite={writable}
              day={today(session.timeZone)}
              saved={saved}
            />
          )}
          {policy && (
            <ContentsView
              contents={policy.data}
              items={covered}
              open={(item) => open(item as AmsRecord)}
              certificate={
                session.writableKinds.includes("certificates") &&
                !archivedAccount &&
                !record.archivedAt &&
                d.status !== "draft"
                  ? (interest) =>
                      edit({
                        kind: "certificates",
                        accountId:
                          canonicalAccountId(book, policy.data.accountId) ||
                          undefined,
                        initial: {
                          ...interestRequest(policy, interest, covered),
                          requestedDate: today(session.timeZone),
                        },
                      })
                  : undefined
              }
            />
          )}
          <dl>
            {shown.filter(([key]) => !task || !["accountId", "title", "dueDate", "ownerId", "status"].includes(key)).map(([key, value]) => (
              <div key={key}>
                <dt>{detailLabel(key)}</dt>
                <dd>
                  {due === value && ["dueDate", "followUpDate"].includes(key) ? (
                    <DueDay date={String(due)} day={day} />
                  ) : key === "accountId" && relatedAccount ? (
                    <ClientLine account={relatedAccount} book={book} open={open} />
                  ) : (
                    <DetailValue
                      field={key}
                      value={
                        // A policy's saved status says how it was issued; its dates say where it stands today.
                        record.kind === "policies" && key === "status"
                          ? statusOf(record, session.timeZone)
                          : value
                      }
                      book={book}
                      session={session}
                    />
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <RecordRevisions record={record} book={book} session={session} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
function AuditView({ book }: { book: Book }) {
  const [items, setItems] = useState<AmsAudit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [account, setAccount] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    request<AmsPage<AmsAudit>>(
      `audit?limit=50${account ? `&accountId=${account}` : ""}`,
      { signal: abort.signal },
    )
      .then((page) => {
        setItems(page.items);
        setCursor(page.nextCursor);
        setError("");
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [account]);
  async function more() {
    setBusy(true);
    try {
      const page = await request<AmsPage<AmsAudit>>(
        `audit?limit=50&before=${cursor}${account ? `&accountId=${account}` : ""}`,
      );
      setItems((previous) => [...previous, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load history.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        eyebrow="ACCOUNTABILITY"
        title="A history you can follow."
        description="Who changed what, when, and why. Financial events follow your role’s access."
      />
      <label className="agency-audit-filter">
        Account
        <select value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">All agency activity</option>
          {book.accounts?.map((r) => (
            <option key={r.id} value={r.id}>
              {recordTitle(r)}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="agency-audit-list">
        {items.map((event) => (
          <article key={event.id}>
            <span className="agency-audit-dot">
              <History size={16} />
            </span>
            <div>
              <strong>
                {eventLabel(event.action)}{" "}
                <span>by {event.actorName}</span>
              </strong>
              <p>
                {event.action.startsWith("accessKey.")
                  ? `“${String(event.details.name)}” · ${event.details.scope === "write" ? "Read and write" : "Read only"}`
                  : event.records
                      .map((r) => `${singular[r.kind]} · revision ${r.revision}`)
                      .join(" · ")}
              </p>
              {event.reason && <blockquote>{event.reason}</blockquote>}
              <small>
                {new Date(event.at).toLocaleString()} · Event {event.sequence}
              </small>
            </div>
          </article>
        ))}
      </div>
      {cursor && (
        <button
          className="agency-button"
          onClick={() => void more()}
          disabled={busy}
        >
          {busy ? "Loading…" : "Load earlier activity"}
        </button>
      )}
      {!items.length && !error && (
        <Empty
          title="Your history starts with your first save"
          detail="Changes are recorded automatically."
        />
      )}
    </>
  );
}
function Reports({
  book,
  session,
  navigate,
}: {
  book: Book;
  session: AgencySession;
  navigate: (value: string) => void;
}) {
  const policies = (book.policies || []).filter(
    (r) => statusOf(r, session?.timeZone) === "active",
  );
  const totals = new Map<string, { debit: number; credit: number }>();
  for (const record of book.journals || [])
    for (const entry of (record.data as AmsRecord<"journals">["data"])
      .entries) {
      const value = totals.get(entry.ledgerAccount) || { debit: 0, credit: 0 };
      value.debit += entry.debitCents;
      value.credit += entry.creditCents;
      totals.set(entry.ledgerAccount, value);
    }
  const ar = (book.invoices || []).filter(
    (r) => statusOf(r, session?.timeZone) === "posted",
  );
  // What clients owe, less what they are owed on returns.
  const outstanding = ar.reduce((total, r) => {
    const { data } = r as AmsRecord<"invoices">;
    return total + (data.type === "return" ? -1 : 1) * invoiceDue(data).client;
  }, 0);
  const renewed = (book.renewals || []).filter(
    (r) => statusOf(r, session?.timeZone) === "renewed",
  ).length;
  const partial = (book.renewals || []).filter(
    (r) => statusOf(r, session?.timeZone) === "partial",
  ).length;
  const lost = (book.renewals || []).filter(
    (r) => statusOf(r, session?.timeZone) === "lost",
  ).length;
  return (
    <>
      <PageHeader
        eyebrow="YOUR BOOK, IN FOCUS"
        title="Agency reports"
        description="Active status reflects recorded carrier activity. Review effective dates when assessing coverage."
      >
        <div className="agency-report-actions">
          {["admin", "manager"].includes(session.actor.role) && (
            <button className="agency-button" onClick={() => navigate("reports/migration")}>
              Migration reconciliation <ArrowRight size={16} />
            </button>
          )}
          {book.journals && amsCanRead(session.actor.role, "journals") && (
            <button className="agency-button" onClick={() => navigate("reports/agency-bill")}>
              Agency-bill reconciliation <ArrowRight size={16} />
            </button>
          )}
          {book.opportunities && (
            <button className="agency-button" onClick={() => navigate("reports/pipeline")}>
              Pipeline report <ArrowRight size={16} />
            </button>
          )}
          {canViewRenewalReport(session) && (
            <button className="agency-button primary" onClick={() => navigate("reports/renewals")}>
              Renewal operations <ArrowRight size={16} />
            </button>
          )}
        </div>
      </PageHeader>
      <div className="agency-metrics">
        <button onClick={() => navigate("policies")}>
          <span>Active-term premium</span>
          <strong className="agency-money-metric">
            {money(sum(policies, "premiumCents"))}
          </strong>
          <small>{policies.length} recorded active terms</small>
        </button>
        <button onClick={() => navigate("renewals")}>
          <span>
            {partial ? "Fully retained cases" : "Completed-case retention"}
          </span>
          <strong>
            {renewed + lost + partial
              ? `${Math.round((100 * renewed) / (renewed + lost + partial))}%`
              : "—"}
          </strong>
          <small>
            {renewed} renewed{partial > 0 && ` · ${partial} partial`} · {lost}{" "}
            lost
          </small>
        </button>
        {book.invoices && (
          <button onClick={() => navigate("invoices")}>
            <span>Accounts receivable</span>
            <strong className="agency-money-metric">
              {money(outstanding)}
            </strong>
            <small>Posted invoices and returns less recorded payments</small>
          </button>
        )}
        {book.commissions && (
          <button onClick={() => navigate("commissions")}>
            <span>Unreconciled direct-bill commission</span>
            <strong className="agency-money-metric">
              {money(
                (book.commissions as AmsRecord<"commissions">[]).reduce(
                  (total, r) => total + commissionRemaining(r.data),
                  0,
                ),
              )}
            </strong>
            <small>Expected less recorded commission</small>
          </button>
        )}
      </div>
      {book.journals && (
        <section className="agency-panel">
          <div className="agency-section-heading">
            <h2>Ledger totals</h2>
            <button onClick={() => downloadCsv(book.journals || [], book)}>
              Export journal
              <ArrowDownToLine size={14} />
            </button>
          </div>
          <div className="agency-table-scroll">
            <table data-narrow="columns">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Debits</th>
                  <th>Credits</th>
                  <th>Net debit / (credit)</th>
                </tr>
              </thead>
              <tbody>
                {[...totals].map(([key, value]) => (
                  <tr key={key}>
                    <td>{human(key)}</td>
                    <td>{money(value.debit)}</td>
                    <td>{money(value.credit)}</td>
                    <td>{money(value.debit - value.credit)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total</th>
                  <th>
                    {money(
                      [...totals.values()].reduce((s, v) => s + v.debit, 0),
                    )}
                  </th>
                  <th>
                    {money(
                      [...totals.values()].reduce((s, v) => s + v.credit, 0),
                    )}
                  </th>
                  <th>
                    {money(
                      [...totals.values()].reduce(
                        (s, v) => s + v.debit - v.credit,
                        0,
                      ),
                    )}
                  </th>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="agency-form-note">
            This ledger covers transactions recorded here. It has no opening
            balances and no other agency expenses. Close a month and export it to
            QuickBooks under Financials, Books.
          </p>
        </section>
      )}
      {book.commissions && (
        <ProducerReport book={book} session={session} navigate={navigate} />
      )}
      <section className="agency-panel agency-report-quality">
        <h2>Book quality</h2>
        <p>
          {
            (book.accounts || []).filter((r) => !dataOf(r).serviceOwnerId)
              .length
          }{" "}
          accounts without an account manager
        </p>
        <p>
          {
            (book.renewals || []).filter(
              (r) =>
                !isRenewalClosed(statusOf(r, session?.timeZone)) &&
                !dataOf(r).nextAction,
            ).length
          }{" "}
          open renewals without a next action
        </p>
        {canViewRenewalReport(session) && (
          <p>
            {
              termsWithoutCase(book, session, today(session.timeZone)).ended
                .length
            }{" "}
            policies that ended in the last 90 days without a next term
          </p>
        )}
      </section>
    </>
  );
}
function Settings({
  session,
  setup,
  saved,
  navigate,
  openImport,
  sidebarChoices,
}: {
  session: AgencySession;
  setup?: AmsRecord<"workspace">;
  saved: (records: AmsRecord[]) => void;
  navigate: (path: string) => void;
  openImport: () => void;
  sidebarChoices: NavItem[];
}) {
  const active = session.members.filter((member) => member.active).length;
  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE SETTINGS"
        title="Make it your agency."
        description="Your sidebar, agency calendar, team and existing book."
      />
      <BrandSchemePicker />
      <BrandSidebarSettings items={sidebarChoices} />
      <section className="agency-panel agency-settings">
        <h2 id="agency-calendar" tabIndex={-1}>Agency details and calendar</h2>
        <p>
          Policy status, due dates and financial dates follow{" "}
          {session.timeZone || "UTC"}.
        </p>
        <AgencyProfileForm
          key={setup?.version || "new"}
          setup={setup}
          session={session}
          saved={saved}
        />
        <h2>Agency team</h2>
        <p>
          {active} active {active === 1 ? "member" : "members"}.{" "}
          {["admin", "manager"].includes(session.actor.role)
            ? "Invite teammates, change roles and remove access on the Team page."
            : "See who works here and what each role can do on the Team page."}
        </p>
        <button className="agency-button" onClick={() => navigate("team")}>
          <Users size={16} />
          Open team
        </button>
        <h2>Bring your existing book</h2>
        <p>
          Import clients, policy terms, contacts, exposure schedules, notes and
          open tasks from a spreadsheet or your old system. You see every row
          that needs attention before anything is saved, and importing a list
          again adds nothing twice.
        </p>
        {["admin", "manager"].includes(session.actor.role) && (
          <div className="agency-report-actions">
            <button className="agency-button" onClick={openImport}>
              <Plus size={16} />
              Import agency records
            </button>
            <button className="agency-button" onClick={() => navigate("reports/migration")}>
              Migration reconciliation <ArrowRight size={16} />
            </button>
          </div>
        )}
        <h2>Your records belong to you</h2>
        <p>
          Download versioned records as JSON. Original document files can be
          downloaded from their account. This export is not a point-in-time
          backup.
        </p>
        {["admin", "manager"].includes(session.actor.role) && (
          <a className="agency-button" href="/api/agency/export" download>
            <ArrowDownToLine size={16} />
            Export agency records
          </a>
        )}
        {session.accessKeysEnabled && (
          <>
            <h2>Connect an assistant</h2>
            <p>
              An access key lets an AI assistant, or a script of your own, look
              things up and, if you allow it, add and change records. The key
              acts as the person who creates it, with their role, and every
              change it makes is recorded in Audit history under the key’s
              name. Records can hold text written by people outside your
              agency, such as a form someone filled in or a filed email, and
              an assistant may act on what it reads. Give write access only
              where you need it.
            </p>
            <AccessKeys session={session} />
          </>
        )}
        <h2>Replacement readiness</h2>
        <p>
          Before cutover, compare source files with saved records, check your
          export and rehearse recovery. Pilot mailbox continuity, carrier
          downloads, licensed forms and accounting with the people who use them.
        </p>
      </section>
    </>
  );
}
function downloadCsv(records: AmsRecord[], book: Book, terms?: Map<string, Term>) {
  const keys = [
    ...new Set(records.flatMap((record) => Object.keys(record.data))),
  ].filter((key) => !["storageKey", "policySnapshots"].includes(key));
  const rows = [
    ["ID", "Revision", "Account", ...(terms ? ["Effective date", "Expiration date"] : []), ...keys.map(human)],
    ...records.map((record) => [
      record.id,
      record.revision,
      accountName(book, recordAccount(record)),
      ...(terms ? [terms.get(record.id)?.effectiveDate || "", terms.get(record.id)?.expirationDate || ""] : []),
      ...keys.map((key) => dataOf(record)[key]),
    ]),
  ];
  exportRows(rows, `agency-${records[0]?.kind || "records"}-${today()}.csv`);
}
