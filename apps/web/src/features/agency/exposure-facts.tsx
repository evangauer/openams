"use client";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import {
  ITEM_FACTS,
  type AmsItemKind,
  type ItemFactField,
} from "@openams/contracts";
import { Choice } from "./picker";
export type Fact = string | number | boolean;
export type Facts = Record<string, Fact>;
function withFact(facts: Facts, key: string, value?: Fact): Facts {
  const { [key]: _before, ...rest } = facts;
  return value === undefined || value === "" ? rest : { ...facts, [key]: value };
}

/** The facts asked for about one kind of item. */
export function FactFields({
  specs,
  facts,
  set,
  children,
}: {
  specs: readonly ItemFactField[];
  facts: Facts;
  set: (value: Facts) => void;
  children?: React.ReactNode;
}) {
  const id = useId();
  const write = (key: string, value?: Fact) => set(withFact(facts, key, value));
  return (
    <div className="account-exposure-fields">
      {specs.map((spec) =>
        spec.type === "boolean" ? (
          <div className="account-exposure-choice" key={spec.key}>
            <span id={`${id}-${spec.key}`}>{spec.label}</span>
            <Choice
              labelledBy={`${id}-${spec.key}`}
              value={
                facts[spec.key] === undefined ? "" : String(facts[spec.key])
              }
              options={[
                { id: "", label: "Not recorded" },
                { id: "true", label: "Yes" },
                { id: "false", label: "No" },
              ]}
              onChange={(next) =>
                write(spec.key, next === "" ? undefined : next === "true")
              }
            />
          </div>
        ) : (
          <label key={spec.key}>
            {spec.label}
            {
              <input
                type={spec.type || "text"}
                step={spec.type === "number" ? "any" : undefined}
                min={spec.type === "number" ? 0 : undefined}
                value={String(facts[spec.key] ?? "")}
                maxLength={1000}
                onChange={(e) =>
                  write(
                    spec.key,
                    e.target.value === ""
                      ? undefined
                      : spec.type === "number"
                        ? Number(e.target.value)
                        : e.target.value,
                  )
                }
              />
            }
          </label>
        ),
      )}
      {children}
    </div>
  );
}

export function ExposureFacts({
  kind,
  value,
  set,
}: {
  kind: string;
  value: unknown;
  set: (value: Facts) => void;
}) {
  const facts = (value || {}) as Facts;
  const specs = ITEM_FACTS[kind as AmsItemKind] || [];
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const custom = Object.keys(facts).filter(
    (key) => !specs.some((spec) => spec.key === key),
  );
  return (
    <div className="agency-field agency-span">
      <span>Exposure schedule</span>
      <FactFields specs={specs} facts={facts} set={set} />
      {custom.map((key) => (
        <div className="account-exposure-custom" key={key}>
          <label>
            {key}
            <input
              value={String(facts[key] ?? "")}
              maxLength={1000}
              onChange={(e) => set({ ...facts, [key]: e.target.value })}
            />
          </label>
          <button
            type="button"
            className="agency-icon-button"
            aria-label={`Remove fact ${key}`}
            onClick={() => set(withFact(facts, key))}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <div className="account-exposure-custom">
        <label>
          Additional fact name
          <input
            value={label}
            maxLength={100}
            onChange={(e) => {
              setLabel(e.target.value);
              setError("");
            }}
          />
        </label>
        <button
          type="button"
          className="agency-button"
          disabled={!label.trim() || Object.keys(facts).length >= 50}
          onClick={() => {
            const key = label.trim();
            if (
              Object.hasOwn(facts, key) ||
              specs.some((spec) => spec.key === key) ||
              ["__proto__", "constructor", "prototype"].includes(key)
            ) {
              setError("Use a distinct field name.");
              return;
            }
            set({ ...facts, [key]: "" });
            setLabel("");
          }}
        >
          <Plus size={14} />
          Add fact
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
