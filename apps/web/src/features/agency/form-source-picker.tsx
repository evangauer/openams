import type { FormSource } from "@openams/contracts";

const itemsOf = (sources: readonly FormSource[], group: string) => [
  ...new Set(
    sources.filter((s) => s.group === group && s.item).map((s) => s.item!),
  ),
];
const within = (
  sources: readonly FormSource[],
  group: string,
  item: string | undefined,
) => sources.filter((s) => s.group === group && s.item === item);

/** What fills one field: a group, which of several, and the fact about it. */
export function SourcePicker({
  sources,
  value,
  change,
  field,
  fixed,
}: {
  sources: readonly FormSource[];
  value: string;
  change: (source: string) => void;
  /** The PDF's own name for the field. */
  field: string;
  /** The choices that take nothing from the records. */
  fixed: Record<string, string>;
}) {
  const current = sources.find((source) => source.key === value);
  const groups = [...new Set(sources.map((source) => source.group))];
  const items = current ? itemsOf(sources, current.group) : [];
  const facts = current ? within(sources, current.group, current.item) : [];
  return (
    <div className="agency-field">
      <span>Fill from</span>
      <div className="af-source">
        <select
          aria-label={`Source for ${field}`}
          value={current ? `group:${current.group}` : value}
          onChange={(e) => {
            const group = e.target.value.replace(/^group:/, "");
            change(
              group === e.target.value
                ? group
                : sources.find((source) => source.group === group)!.key,
            );
          }}
        >
          {Object.entries(fixed).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
          {groups.map((group) => (
            <option key={group} value={`group:${group}`}>
              {group}
            </option>
          ))}
        </select>
        {current && items.length > 0 && (
          <select
            aria-label={`Which ${current.group.toLowerCase()} for ${field}`}
            value={current.item}
            onChange={(e) => {
              const next = within(sources, current.group, e.target.value);
              change(
                (next.find((source) => source.label === current.label) ??
                  next[0])!.key,
              );
            }}
          >
            {items.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        )}
        {facts.length > 0 && (
          <select
            aria-label={`Detail for ${field}`}
            value={value}
            onChange={(e) => change(e.target.value)}
          >
            {facts.map((source) => (
              <option key={source.key} value={source.key}>
                {source.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
