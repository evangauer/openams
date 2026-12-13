"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, Plus } from "lucide-react";
import type { PreviewPage } from "@/lib/server/preview-pages";
import { badgeSlots, BADGE_LIMIT } from "./overview-badges";

export type OverviewPage = PreviewPage & { intro?: string };

export const openAmsPage: OverviewPage = {
  heading: "Your agency.",
  emphasis: "One workspace.",
  intro: "OpenAMS keeps clients, policies and renewals together.",
  questions: [
    {
      question: "What can my team do in OpenAMS?",
      answer: "Open a client’s account to see policies and documents, assign a follow-up to a teammate or check which renewals are coming up.",
    },
    {
      question: "Can I look around before activating?",
      answer: "Yes. Choose Explore the tools and open any tool to see it with sample records. Only an agency administrator can start activation.",
    },
  ],
};

type Place = NonNullable<PreviewPage["places"]>[number];

function PlaceBadge({ place, index }: { place: Place; index: number }) {
  return (
    <span className="agency-overview-place" data-tone={index % 7} title={place.name} aria-hidden="true">
      {place.code}
    </span>
  );
}

function AgencyLocations({ places }: { places: Place[] }) {
  const [turn, setTurn] = useState<number | null>(0);
  const rotating = places.length > BADGE_LIMIT;
  const inspecting = useRef(false);

  useEffect(() => {
    if (!rotating) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: number | undefined;
    function sync() {
      window.clearInterval(timer);
      if (motion.matches) {
        setTurn(null);
        return;
      }
      setTurn(current => current ?? 0);
      if (!document.hidden) {
        timer = window.setInterval(() => {
          if (!inspecting.current) setTurn(current => (current ?? 0) + 1);
        }, 2600);
      }
    }
    sync();
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [rotating]);

  return (
    <div className="agency-overview-places">
      <span>Used by agencies<span className="agency-visually-hidden"> in {places.map(item => item.name).join(", ")}</span></span>
      <span className="agency-overview-badges" aria-hidden="true"
        onPointerEnter={event => { inspecting.current = event.pointerType === "mouse"; }}
        onPointerLeave={() => { inspecting.current = false; }}>
        {badgeSlots(places.length, turn).map(({ index, previous }) => (
          <span className="agency-overview-slot" key={places[index]!.code}>
            {previous !== undefined && <PlaceBadge place={places[previous]!} index={previous} />}
            <PlaceBadge place={places[index]!} index={index} />
          </span>
        ))}
      </span>
    </div>
  );
}

export function OverviewHeader({ label, page, explore, exploreLabel, children }: {
  label: string;
  page: OverviewPage;
  explore: () => void;
  exploreLabel: string;
  children: ReactNode;
}) {
  return (
    <header className="agency-overview-head">
      <div>
        <h1 id="agency-preview-title">
          <span className="agency-visually-hidden">{label}. </span>
          {page.heading} <span>{page.emphasis}</span>
        </h1>
        {page.intro && <p>{page.intro}</p>}
        {page.places?.length ? <AgencyLocations places={page.places} /> : null}
      </div>
      {children || (
        <button type="button" className="agency-button primary" onClick={explore}>
          {exploreLabel} <ArrowDown size={16} aria-hidden="true" />
        </button>
      )}
    </header>
  );
}

export function OverviewInfo({ label, page }: { label: string; page: PreviewPage }) {
  return (
    <div className="agency-overview-info">
      {page.quotes?.length ? (
        <section className="agency-overview-voices" aria-label="From agencies">
          {page.quotes.map(({ quote, attribution, place }) => {
            const index = page.places?.findIndex(item => item.code === place) ?? -1;
            const location = page.places?.[index];
            return (
              <figure key={quote}>
                <blockquote>“{quote}”</blockquote>
                <figcaption>
                  {location && <PlaceBadge place={location} index={index} />}
                  <span>{location && <strong>{location.name}</strong>}{attribution}</span>
                </figcaption>
              </figure>
            );
          })}
        </section>
      ) : null}
      <section className="agency-overview-faq">
        <h2>Questions about {label}</h2>
        {page.questions.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question}<Plus size={18} aria-hidden="true" /></summary>
            <p>{answer}</p>
          </details>
        ))}
      </section>
    </div>
  );
}
