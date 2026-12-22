import { human } from "./model";

type Address = Partial<Record<string, unknown>>;

/** A mailing address typed in five boxes. */
export function AddressFields({
  id,
  label,
  value,
  set,
}: {
  id?: string;
  label: string;
  value: Address | null | undefined;
  set: (value: Address) => void;
}) {
  return (
    <div id={id} className="agency-address">
      {["line1", "line2", "city", "state", "postalCode"].map((key) => (
        <input
          key={key}
          aria-label={`${label} ${human(key)}`}
          placeholder={
            { line1: "Street", line2: "Suite or unit", postalCode: "ZIP" }[
              key
            ] || human(key)
          }
          maxLength={key === "state" ? 2 : 200}
          value={String(value?.[key] || "")}
          onChange={(e) =>
            set({ ...value, [key]: e.target.value, country: "US" })
          }
        />
      ))}
    </div>
  );
}
