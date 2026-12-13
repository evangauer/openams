"use client";

import type { ReactNode } from "react";
import { ArrowDown, Plus } from "lucide-react";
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

type Place = NonNullable<PreviewPage["places"]>[number];

function PlaceBadge({ place, index }: { place: Place; index: number }) {
  return (
    <span className="agency-overview-place" data-tone={index % 7} title={place.name} aria-hidden="true">
      {place.code}
    </span>
  );
}

function AgencyLocations({ places }: { places: Place[] }) {
  return (
    <div className="agency-overview-places">
      <span>Used by agencies<span className="agency-visually-hidden"> in {places.map(item => item.name).join(", ")}</span></span>
      <span className="agency-overview-badges">
        {places.map((place, index) => <PlaceBadge key={place.code} place={place} index={index} />)}
      </span>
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
