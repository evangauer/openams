"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, Pause, Play, Plus } from "lucide-react";
import type { PreviewPage } from "@/lib/server/preview-pages";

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

function AgencyLocations({ places }: { places: NonNullable<PreviewPage["places"]> }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setStill(motion.matches);
    update();
    motion.addEventListener("change", update);
    return () => motion.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (paused || still || places.length < 2) return;
    const timer = window.setInterval(() => setIndex(i => (i + 1) % places.length), 3200);
    return () => window.clearInterval(timer);
  }, [paused, still, places.length]);

  const place = places[index % places.length]!;
  const names = places.map(item => item.name).join(", ");
  return (
    <div className="agency-overview-places">
      <span>Used by agencies in</span>
      <span className="agency-visually-hidden">{names}</span>
      {still ? <strong aria-hidden="true">{names}</strong> : (
        <>
          <span className="agency-overview-place" aria-hidden="true" key={place.code}>
            <span>{place.code}</span> {place.name}
          </span>
          {places.length > 1 && (
            <button type="button" aria-label={paused ? "Resume locations" : "Pause locations"} onClick={() => setPaused(!paused)}>
              {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function OverviewHeader({ label, page, explore, children }: {
  label: string;
  page: OverviewPage;
  explore: () => void;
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
          Explore the tools <ArrowDown size={16} aria-hidden="true" />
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
          {page.quotes.map(({ quote, attribution }) => (
            <figure key={quote}>
              <blockquote>“{quote}”</blockquote>
              <figcaption>{attribution}</figcaption>
            </figure>
          ))}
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
