"use client";

import type { PreviewApp } from "@/lib/server/preview-pages";
import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronRight, CirclePlay, Layers3, type LucideIcon } from "lucide-react";
import { OverviewHeader, OverviewInfo, openAmsPage, type OverviewPage } from "./overview-page";
import { appIcon } from "./app-icon";
import { InterestDialog, interestShareNote } from "./app-interest";
import {
  FEATURED_TOOLS, OPENAMS_PREVIEW, TOOL_GROUPS, TOOL_PREVIEWS, toolDemoUrl, toolScreenshot, type PreviewTool, type ToolGroup,
} from "./tool-previews";

/** The large visual beside a preview's copy. */
export type PreviewVisual =
  /** A public page a connected app chose to show (its preview's embedUrl). */
  | { kind: "embed"; url: string; title: string }
  /** A screenshot of an OpenAMS tool (apps/web/public/previews). */
  | { kind: "screenshot"; src: string; alt: string; caption: string };

export type PreviewLink = { label: string; url: string };

/** Remove the loading mark even if the embedded page never fires load. */
const EMBED_REVEAL_MS = 8_000;

/** How long the pointer rests on a tool before the overview shows it, so passing over one doesn't. */
const PEEK_DWELL_MS = 150;

export function ActivationButton({ open }: { open: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <>
    <button type="button" className="agency-button primary" disabled={busy} onClick={async () => {
      setError("");
      setBusy(true);
      try {
        await open();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "Could not open the activation page.");
        setBusy(false);
      }
    }}>{busy ? "Opening…" : "Activate OpenAMS"}</button>
    {error && <p role="alert">{error}</p>}
  </>;
}

/**
 * A public page in a sandboxed frame. OpenAMS sends it nothing: no assertion, no messages,
 * no referrer. Only the selected preview mounts. Let its first paint show immediately.
 */
function PreviewEmbed({ url, title, icon: Icon, tour, autoplay }: {
  url: string; title: string; icon: LucideIcon; tour?: boolean; autoplay?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const reveal = window.setTimeout(() => setLoaded(true), EMBED_REVEAL_MS);
    return () => window.clearTimeout(reveal);
  }, []);
  return (
    <div className="agency-preview-frame" data-loaded={loaded ? "" : undefined}>
      <iframe src={url} title={title} allowFullScreen loading="eager" referrerPolicy="no-referrer"
        sandbox={tour ? "allow-scripts allow-same-origin" : "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"}
        allow={tour || autoplay ? "autoplay" : undefined}
        onLoad={() => setLoaded(true)} />
      {!loaded && <span className="agency-preview-placeholder" aria-hidden="true"><Icon size={28} /></span>}
    </div>
  );
}

/** A screenshot in a plain browser frame, so every preview reads as part of one product. */
function PreviewScreenshot({ src, alt, caption }: { src: string; alt: string; caption: string }) {
  return (
    <figure className="agency-preview-frame agency-preview-browser">
      <div className="agency-preview-browser-bar" aria-hidden="true">
        <span /><span /><span />
        <span className="agency-preview-browser-title">{caption}</span>
      </div>
      <img src={src} alt={alt} width={1280} height={800} loading="lazy" decoding="async" />
    </figure>
  );
}

type PreviewActionsProps = {
  /** Activates OpenAMS for the agency; absent for people who can't. */
  activate?: () => Promise<void>;
  /** The page's own primary button (a connected app's preview action), in place of activation. */
  action?: PreviewLink;
  /** A connected app's interest button, in place of an action or activation, with what it shares under it. */
  interest?: { label: string; note: string; onOpen: () => void };
  /** A secondary link to try it elsewhere. */
  demo?: PreviewLink;
};

function PreviewDemo({ label, url }: PreviewLink) {
  return (
    <a className="agency-button" href={url} target="_blank" rel="noopener noreferrer">
      <CirclePlay size={16} aria-hidden="true" /> {label}
    </a>
  );
}

function PreviewActions({ activate, action, interest, demo }: PreviewActionsProps) {
  const noteId = useId();
  return (
    <div className="agency-feature-preview-actions">
      {interest ? (
        <button type="button" className="agency-button primary" aria-describedby={noteId} onClick={interest.onOpen}>{interest.label}</button>
      ) : action ? (
        <a className="agency-button primary" href={action.url} target="_blank" rel="noopener noreferrer">
          {action.label} <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      ) : activate ? (
        <ActivationButton open={activate} />
      ) : (
        <p className="agency-preview-note">Ask your agency&apos;s administrator to activate OpenAMS.</p>
      )}
      {demo && <PreviewDemo {...demo} />}
      {interest && <p id={noteId} className="agency-preview-note agency-interest-note">{interest.note}</p>}
    </div>
  );
}

function PreviewBody({ description, highlights }: { description: string; highlights?: readonly string[] }) {
  return (
    <div className="agency-preview-body">
      <p className="agency-preview-description">{description}</p>
      {highlights && highlights.length > 0 && (
        <ul className="agency-preview-highlights">
          {highlights.map((highlight) => (
            <li key={highlight}>
              <span aria-hidden="true"><Check size={13} strokeWidth={2.5} /></span>
              {highlight}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Keep the player mounted while the person reads more or opens an interest dialog. */
function PreviewOverview({ label, icon: Icon, logo, player, interest, page, exploreLabel = "Explore features", children }: {
  label: string;
  icon: LucideIcon;
  logo?: string;
  player: ReactNode;
  exploreLabel?: string;
  page?: OverviewPage;
  interest?: PreviewActionsProps["interest"];
  children: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  function explore() {
    const panel = details.current;
    if (!panel) return;
    panel.open = true;
    panel.querySelector("summary")?.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
  }
  return (
    <section className="agency-preview agency-overview" aria-labelledby="agency-preview-title" data-visual="tour">
      <div className="agency-overview-inner" data-interest={interest ? "" : undefined} data-page={page ? "" : undefined}>
        {page ? (
          <OverviewHeader label={label} page={page} explore={explore} exploreLabel={exploreLabel}>
            {interest && <PreviewActions interest={interest} />}
          </OverviewHeader>
        ) : <h1 id="agency-preview-title" className="agency-visually-hidden">{label}</h1>}
        {player}
        {interest && !page && <PreviewActions interest={interest} />}
        <details ref={details} className="agency-overview-details" onToggle={({ currentTarget }) => {
          // A phone may have room for the summary alone below the film.
          if (currentTarget.open && currentTarget.getBoundingClientRect().top > window.innerHeight / 2) {
            currentTarget.scrollIntoView({ block: "start" });
          }
        }}>
          <summary>
            {logo ? <img className="agency-preview-icon agency-preview-logo" src={logo} alt="" width={28} height={28} />
              : <Icon size={18} aria-hidden="true" />}
            Explore {label}
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <div className="agency-overview-content">{children}</div>
        </details>
        {page && <OverviewInfo label={label} page={page} />}
      </div>
    </section>
  );
}

/**
 * A locked page in a pending agency's workspace: what it is, a few points, the way to unlock
 * it and what it looks like. A screenshot sits beside the copy; an app's own page (an embed,
 * often an animated tour) spans the width under it, so the tour is shown near full size. On a
 * phone the visual comes after the title. An embed with a page or interest action leads with the player.
 */
export function FeaturePreview({
  eyebrow = "Feature preview", label, description, highlights, icon: Icon, logo, group, activate, action, interest, demo, visual,
  visualFooter, back, children, page,
}: PreviewActionsProps & {
  eyebrow?: string;
  label: string;
  description: string;
  highlights?: readonly string[];
  icon: LucideIcon;
  /** A connected app's logo, in place of the icon beside the eyebrow. */
  logo?: string;
  /** An OpenAMS tool's family, which colors its icon. */
  group?: ToolGroup;
  visual?: PreviewVisual;
  page?: OverviewPage;
  /** Under the visual, in its column. */
  visualFooter?: ReactNode;
  /** A way back to the page this one was opened from, above the title. */
  back?: { label: string; onClick: () => void };
  /** More of the page, under the preview. */
  children?: ReactNode;
}) {
  if (visual?.kind === "embed" && (interest || page) && !action && !back && !visualFooter) {
    return (
      <PreviewOverview label={label} icon={Icon} logo={logo} interest={interest} page={page}
        player={<PreviewEmbed key={visual.url} url={visual.url} title={visual.title} icon={Icon} autoplay={!!page} />}>
        <PreviewBody description={description} highlights={highlights} />
        {demo && <PreviewDemo {...demo} />}
        {children}
      </PreviewOverview>
    );
  }
  return (
    <section className="agency-preview" aria-labelledby="agency-preview-title" data-visual={visual?.kind}>
      {back && (
        <button type="button" className="agency-preview-back" onClick={back.onClick}>
          <ArrowLeft size={15} aria-hidden="true" /> {back.label}
        </button>
      )}
      <div className="agency-preview-layout">
        <header className="agency-preview-head">
          <p className="agency-preview-eyebrow" data-group={group}>
            {logo
              ? <img className="agency-preview-icon agency-preview-logo" src={logo} alt="" aria-hidden="true" width={28} height={28} />
              : <span className="agency-preview-icon" aria-hidden="true"><Icon size={16} /></span>}
            {eyebrow}
          </p>
          <h1 id="agency-preview-title">{label}</h1>
        </header>
        {visual && (
          <div className="agency-preview-visual">
            {visual.kind !== "screenshot"
              ? <PreviewEmbed key={visual.url} url={visual.url} title={visual.title} icon={Icon} />
              : <PreviewScreenshot src={visual.src} alt={visual.alt} caption={visual.caption} />}
            {visualFooter}
          </div>
        )}
        <PreviewBody description={description} highlights={highlights} />
        <PreviewActions activate={activate} action={action} interest={interest} demo={demo} />
      </div>
      {children}
    </section>
  );
}

/** A registered app this person can't open, as its preview describes it (docs/connected-apps.md). */
export function AppPreview({ app, activate }: { app: PreviewApp; activate?: () => Promise<void> }) {
  const preview = app.preview!;
  const [interested, setInterested] = useState(false);
  return (
    <>
      <FeaturePreview eyebrow={preview.tagline ?? "App preview"} label={app.label} icon={appIcon(app)} logo={app.logo} page={app.page}
        description={preview.description} highlights={preview.highlights} activate={activate} action={preview.action}
        interest={preview.interest ? {
          label: preview.interest.label, note: interestShareNote(app.label), onOpen: () => setInterested(true),
        } : undefined}
        demo={preview.demoUrl ? { label: "Explore the demo", url: preview.demoUrl } : undefined}
        visual={preview.embedUrl ? { kind: "embed", url: preview.embedUrl, title: `${app.label} preview` } : undefined} />
      {preview.interest && <InterestDialog app={app} open={interested} onClose={() => setInterested(false)} />}
    </>
  );
}

export type OpenAmsTool = { view: PreviewTool; label: string; icon: LucideIcon };

const GROUP_ORDER = Object.keys(TOOL_GROUPS) as ToolGroup[];
const featuredTool = (view: PreviewTool) => (FEATURED_TOOLS as readonly PreviewTool[]).includes(view);

/** A configured tour leads with the film. Without one, use the local screenshot gallery. */
export function OpenAmsPreview({ tools, openTool, activate, demoUrl, tourUrl }: {
  tourUrl?: string;
  tools: readonly OpenAmsTool[];
  openTool: (view: PreviewTool) => void;
  activate?: () => Promise<void>;
  /** The demo deployment (NEXT_PUBLIC_DEMO_URL), for "Try the live demo". */
  demoUrl?: string;
}) {
  const [shown, setShown] = useState<PreviewTool>(FEATURED_TOOLS[0]);
  const dwell = useRef<number | undefined>(undefined);
  useEffect(() => {
    // The film and its poster should never compete with the gallery for bandwidth.
    if (tourUrl) return;
    for (const view of FEATURED_TOOLS) new Image().src = toolScreenshot(view);
    return () => window.clearTimeout(dwell.current);
  }, [tourUrl]);

  const featured = FEATURED_TOOLS.flatMap((view) => tools.find((tool) => tool.view === view) ?? []);
  const more = tools.filter(({ view }) => !featuredTool(view)).sort((a, b) =>
    GROUP_ORDER.indexOf(TOOL_PREVIEWS[a.view].group) - GROUP_ORDER.indexOf(TOOL_PREVIEWS[b.view].group));
  const groups = GROUP_ORDER.filter((group) => tools.some(({ view }) => TOOL_PREVIEWS[view].group === group));
  const current = tools.find(({ view }) => view === shown) ?? featured[0] ?? tools[0];
  const view = current?.view ?? FEATURED_TOOLS[0];
  const label = current?.label ?? "My day";

  // A tool opened far down the list must start with its heading and back control in view.
  function chooseTool(tool: PreviewTool) {
    openTool(tool);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  const tile = ({ view: tool, label: name, icon: Icon }: OpenAmsTool) => (
    <li key={tool}>
      <button type="button" data-group={TOOL_PREVIEWS[tool].group} data-shown={!tourUrl && tool === view ? "" : undefined}
        onClick={() => chooseTool(tool)} onFocus={() => { if (!tourUrl) setShown(tool); }}
        onPointerEnter={(event: PointerEvent) => {
          if (tourUrl || event.pointerType !== "mouse") return;
          window.clearTimeout(dwell.current);
          new Image().src = toolScreenshot(tool);
          dwell.current = window.setTimeout(() => setShown(tool), PEEK_DWELL_MS);
        }}
        onPointerLeave={() => window.clearTimeout(dwell.current)}>
        <span className="agency-preview-tool-icon" aria-hidden="true"><Icon size={17} /></span>
        <span className="agency-preview-tool-text">
          <strong>{name}</strong>
          {!tourUrl && <small>{TOOL_PREVIEWS[tool].description}</small>}
        </span>
        <ChevronRight className="agency-preview-tool-arrow" size={16} aria-hidden="true" />
      </button>
    </li>
  );

  const demo = demoUrl ? { label: "Try the live demo", url: demoUrl } : undefined;
  if (tourUrl) {
    return (
      <PreviewOverview label="OpenAMS" icon={Layers3} page={openAmsPage} exploreLabel="Explore the tools"
        player={<PreviewEmbed url={tourUrl} title="OpenAMS overview" icon={Layers3} tour />}>
        <PreviewActions activate={activate} demo={demo} />
        {tools.length > 0 && (
          <div className="agency-preview-tools">
            <ul className="agency-preview-more" aria-label="Agency tools">
              {featured.map(tile)}
              {more.map(tile)}
            </ul>
          </div>
        )}
        <a href={tourUrl} target="_blank" rel="noopener noreferrer">
          Open video in a new tab <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </PreviewOverview>
    );
  }

  return (
    <FeaturePreview eyebrow={OPENAMS_PREVIEW.tagline} label="OpenAMS" icon={Layers3} logo="/brand/openams-mark.svg"
      description={OPENAMS_PREVIEW.description} highlights={OPENAMS_PREVIEW.highlights} activate={activate}
      demo={demo}
      visual={{
        kind: "screenshot", src: toolScreenshot(view), caption: `OpenAMS · ${label}`,
        alt: `${label} in OpenAMS, showing a fictional demo agency's work.`,
      }}
      visualFooter={current && (
        <div className="agency-preview-peek">
          <div className="agency-preview-pills" role="group" aria-label="Show a tool">
            {featured.map(({ view: tool, label: name }) => (
              <button key={tool} type="button" data-group={TOOL_PREVIEWS[tool].group} aria-pressed={tool === view}
                onClick={() => { window.clearTimeout(dwell.current); setShown(tool); }}>{name}</button>
            ))}
          </div>
          <p className="agency-preview-peek-line" data-group={TOOL_PREVIEWS[view].group}>
            <span><strong>{label}</strong> {TOOL_PREVIEWS[view].description}</span>
            <button type="button" onClick={() => chooseTool(view)}>
              See more <ArrowRight size={14} aria-hidden="true" />
            </button>
          </p>
        </div>
      )}>
      <section className="agency-preview-tools" aria-labelledby="agency-preview-tools-title">
        <div className="agency-preview-tools-head">
          <h2 id="agency-preview-tools-title">What&apos;s inside</h2>
          <ul className="agency-preview-legend" aria-label="Tool families">
            {groups.map((group) => <li key={group} data-group={group}><span aria-hidden="true" />{TOOL_GROUPS[group]}</li>)}
          </ul>
        </div>
        <ul className="agency-preview-featured">{featured.map(tile)}</ul>
        {more.length > 0 && <>
          <h3>More tools</h3>
          <ul className="agency-preview-more">{more.map(tile)}</ul>
        </>}
      </section>
    </FeaturePreview>
  );
}

/** One of OpenAMS's own tools, locked until the agency activates OpenAMS. */
export function ToolPreview({ view, label, icon, activate, demoUrl, back }: {
  view: PreviewTool;
  label: string;
  icon: LucideIcon;
  activate?: () => Promise<void>;
  /** The demo deployment (NEXT_PUBLIC_DEMO_URL), for "Try it live". */
  demoUrl?: string;
  /** Back to the OpenAMS overview. */
  back?: () => void;
}) {
  const { group, description, highlights } = TOOL_PREVIEWS[view];
  return (
    <FeaturePreview eyebrow="Feature preview" label={label} icon={icon} group={group} description={description}
      highlights={highlights} activate={activate} back={back ? { label: "All of OpenAMS", onClick: back } : undefined}
      demo={demoUrl ? { label: "Try it live", url: toolDemoUrl(demoUrl, view) } : undefined}
      visual={{
        kind: "screenshot", src: toolScreenshot(view), caption: `OpenAMS · ${label}`,
        alt: `${label} in OpenAMS, showing a fictional demo agency's records.`,
      }} />
  );
}
