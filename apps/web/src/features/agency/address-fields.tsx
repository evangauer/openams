type Address = Partial<Record<string, unknown>>;

/** Each box by its everyday name, shown in it and read out by screen readers. */
const boxes = {
  line1: "Street",
  line2: "Suite or unit",
  city: "City",
  state: "State",
  postalCode: "ZIP",
};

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
      {Object.entries(boxes).map(([key, name]) => (
        <input
          key={key}
          aria-label={`${label}: ${name}`}
          placeholder={name}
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
