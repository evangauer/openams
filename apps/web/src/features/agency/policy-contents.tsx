"use client";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import {
  AMS_INTEREST_TYPES,
  interestLine,
  ITEM_FACTS,
  itemLine,
  usualContents,
  type AmsCoverage,
  type AmsInterestType,
  type AmsItem,
  type AmsItemKind,
  type AmsPolicyForm,
  type AmsPolicyInterest,
  type AmsPolicyItem,
} from "@openams/contracts";
import { AddressFields } from "./address-fields";
import {
  addItem,
  addUsual,
  amountText,
  appliesText,
  changeItem,
  coverable,
  draftItems,
  dropItem,
  itemCoverages,
  itemDeductible,
  itemLabel,
  ITEM_WORDS,
  listItem,
  newInterest,
  parseForms,
  premiumNote,
  setItemDeductible,
  shownOnItem,
  toggleApplies,
  usualCoverages,
  type ContentsDraft,
  type Exposure,
} from "./contents-model";
import { FactFields, type Facts } from "./exposure-facts";
import { money, type AmsRecord, type Book } from "./model";
import { Picker } from "./picker";
import "./picker.css";
import "./policy-contents.css";

const KINDS = Object.keys(ITEM_WORDS) as AmsItemKind[];
/** Kinds whose own name is asked for. The others are named by their details. */
const NAMED: Partial<Record<AmsItemKind, string>> = {
  driver: "Full name",
  building: "Name for this property",
  location: "Name for this location",
  equipment: "Description",
};
const PLACED: Partial<Record<AmsItemKind, string>> = {
  vehicle: "Garaging address",
  building: "Address",
  location: "Address",
};

/** What a policy covers: coverages, items, who else has an interest, and its forms. */
export function ContentsEditor({
  line,
  draft,
  set,
  saved,
  book,
  premiumCents,
  request = false,
  lockSaved = "",
}: {
  line: string;
  draft: ContentsDraft;
  set: (draft: ContentsDraft) => void;
  /** The account's vehicles, people and property. */
  saved: Exposure[];
  book: Book;
  premiumCents?: number | null;
  /** Asking a carrier for coverage: nothing is priced and there are no forms yet. */
  request?: boolean;
  /** Why details already on the account can't change here. */
  lockSaved?: string;
}) {
  const id = useId();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const items = draftItems(draft, saved);
  const usual = usualContents(line);
  const more = usualCoverages(line, draft);
  const unlisted = saved.filter((item) => !draft.exposureIds.includes(item.id));
  // The kinds this line usually has come first.
  const offered = unlisted.filter((item) =>
    usual.items.includes(item.data.kind),
  );
  const others = KINDS.filter((kind) => !usual.items.includes(kind));
  const patch = (changes: Partial<ContentsDraft>) =>
    set({ ...draft, ...changes });
  const toggle = (key: string) =>
    setOpened((keys) => {
      const next = new Set(keys);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const add = (kind: AmsItemKind) => {
    const key = crypto.randomUUID();
    set(addItem(draft, kind, key));
    toggle(key);
  };
  const setCoverage = (index: number, row: AmsCoverage) =>
    patch({ coverages: draft.coverages.with(index, row) });
  const setInterest = (index: number, row: AmsPolicyInterest) =>
    patch({ interests: draft.interests.with(index, row) });
  const note = request ? "" : premiumNote(draft.coverages, premiumCents);
  return (
    <div className="pc" data-priced={!request || undefined}>
      <Section title="Coverages">
        {draft.coverages.some((row) => !shownOnItem(row, items, line)) && (
          <div className="pc-coverages">
            <div className="pc-coverage pc-columns" aria-hidden="true">
              <span>Coverage</span>
              <span>Limit</span>
              <span>Deductible</span>
              {!request && <span>Premium</span>}
            </div>
            {draft.coverages.map((row, index) => {
              if (shownOnItem(row, items, line)) return null;
              const called = row.name || `coverage ${index + 1}`;
              return (
                <div className="pc-row" key={index}>
                  <div className="pc-coverage agency-field">
                    <input
                      aria-label={`Coverage ${index + 1}`}
                      placeholder="Coverage"
                      maxLength={500}
                      value={row.name}
                      onChange={(e) =>
                        setCoverage(index, { ...row, name: e.target.value })
                      }
                    />
                    <input
                      aria-label={`Limit for ${called}`}
                      placeholder="Limit"
                      maxLength={500}
                      value={row.limit}
                      onChange={(e) =>
                        setCoverage(index, { ...row, limit: e.target.value })
                      }
                      onBlur={() =>
                        asAmount(row.limit, (limit) =>
                          setCoverage(index, { ...row, limit }),
                        )
                      }
                    />
                    <input
                      aria-label={`Deductible for ${called}`}
                      placeholder="Deductible"
                      maxLength={500}
                      value={row.deductible}
                      onChange={(e) =>
                        setCoverage(index, {
                          ...row,
                          deductible: e.target.value,
                        })
                      }
                      onBlur={() =>
                        asAmount(row.deductible, (deductible) =>
                          setCoverage(index, { ...row, deductible }),
                        )
                      }
                    />
                    {!request && (
                      <input
                        aria-label={`Premium for ${called}`}
                        placeholder="Premium"
                        type="number"
                        min={0}
                        step="0.01"
                        value={
                          row.premiumCents === undefined
                            ? ""
                            : row.premiumCents / 100
                        }
                        onChange={(e) => {
                          const { premiumCents: _before, ...rest } = row;
                          setCoverage(
                            index,
                            e.target.value === ""
                              ? rest
                              : {
                                  ...rest,
                                  premiumCents: Math.round(
                                    Number(e.target.value) * 100,
                                  ),
                                },
                          );
                        }}
                      />
                    )}
                    <Remove
                      label={`Remove ${called}`}
                      onClick={() =>
                        patch({
                          coverages: draft.coverages.filter(
                            (_, i) => i !== index,
                          ),
                        })
                      }
                    />
                  </div>
                  <AppliesTo
                    row={row}
                    items={items}
                    change={(next) => setCoverage(index, next)}
                  />
                </div>
              );
            })}
          </div>
        )}
        {note && <p className="pc-note">{note}</p>}
        <div className="pc-actions">
          {more.length > 0 && (
            <Add onClick={() => set(addUsual(line, draft))}>
              {draft.coverages.length
                ? `Add the other usual coverages (${more.length})`
                : `Add the usual coverages for ${line}`}
            </Add>
          )}
          <Add
            onClick={() =>
              patch({
                coverages: [
                  ...draft.coverages,
                  { name: "", limit: "", deductible: "", notes: "" },
                ],
              })
            }
          >
            Add a coverage
          </Add>
        </div>
      </Section>

      <Section title="What and who it covers">
        {KINDS.map((kind) => {
          const rows = items.filter((item) => item.data.kind === kind);
          return (
            rows.length > 0 && (
              <div key={kind}>
                <h5>{ITEM_WORDS[kind].many}</h5>
                <ul className="pc-items">
                  {rows.map((item) => (
                    <Card
                      key={item.id}
                      name={itemLabel(item)}
                      detail={detail(item)}
                      open={opened.has(item.id)}
                      toggle={() => toggle(item.id)}
                      remove={() => set(dropItem(draft, item.id))}
                    >
                      <ItemFields
                        item={item}
                        draft={draft}
                        line={line}
                        set={set}
                        change={(changes) =>
                          set(changeItem(draft, saved, item.id, changes))
                        }
                        locked={
                          saved.some(({ id: other }) => other === item.id)
                            ? lockSaved
                            : ""
                        }
                      />
                    </Card>
                  ))}
                </ul>
              </div>
            )
          );
        })}
        <Existing
          items={offered}
          others={unlisted.filter((item) => !offered.includes(item))}
          add={(ids) => set(ids.reduce(listItem, draft))}
        />
        <div className="pc-actions">
          {usual.items.map((kind) => (
            <Add key={kind} onClick={() => add(kind)}>
              Add {ITEM_WORDS[kind].one}
            </Add>
          ))}
          {others.length > 0 && (
            <select
              className="pc-other"
              aria-label="Add something else"
              value=""
              onChange={(e) => add(e.target.value as AmsItemKind)}
            >
              <option value="" disabled>
                Something else…
              </option>
              {others.map((kind) => (
                <option key={kind} value={kind}>
                  Add {ITEM_WORDS[kind].one}
                </option>
              ))}
            </select>
          )}
        </div>
      </Section>

      <Section title="Others with an interest">
        {draft.interests.length > 0 && (
          <ul className="pc-items">
            {draft.interests.map((row, index) => (
              <Card
                key={row.id}
                name={
                  row.name ||
                  `New ${AMS_INTEREST_TYPES[row.type].toLowerCase()}`
                }
                detail={[
                  AMS_INTEREST_TYPES[row.type],
                  row.reference && `No. ${row.reference}`,
                  coverable(items).length > 0 && appliesText(row, items),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                open={opened.has(row.id)}
                toggle={() => toggle(row.id)}
                remove={() =>
                  patch({
                    interests: draft.interests.filter((_, i) => i !== index),
                  })
                }
              >
                <InterestFields
                  row={row}
                  items={items}
                  book={book}
                  change={(next) => setInterest(index, next)}
                />
              </Card>
            ))}
          </ul>
        )}
        <div className="pc-actions">
          {(usual.interests.length
            ? usual.interests.slice(0, 2)
            : (["other"] as const)
          ).map((type) => (
            <Add
              key={type}
              onClick={() => {
                const key = crypto.randomUUID();
                const one = coverable(items);
                patch({
                  interests: [
                    ...draft.interests,
                    newInterest(
                      type,
                      key,
                      // Who finances the only vehicle has an interest in that one.
                      one.length === 1 && type !== "additional_insured"
                        ? one[0].id
                        : undefined,
                    ),
                  ],
                });
                toggle(key);
              }}
            >
              Add {AMS_INTEREST_TYPES[type].toLowerCase()}
            </Add>
          ))}
        </div>
      </Section>

      {!request && (
        <Forms id={id} forms={draft.forms} set={(forms) => patch({ forms })} />
      )}
    </div>
  );
}

const detail = (item: AmsItem) => {
  const text = itemLine(item);
  const name = itemLabel(item);
  if (!text.startsWith(`${name}, `)) return "";
  const rest = text.slice(name.length + 2);
  return rest[0].toUpperCase() + rest.slice(1);
};

/** Leaving a field writes a plain number as an amount, and touches nothing else. */
const asAmount = (typed: string, set: (text: string) => void) => {
  const text = amountText(typed);
  if (text !== typed) set(text);
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pc-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}
function Add({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="pc-add" onClick={onClick}>
      <Plus size={14} aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}
function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="pc-remove"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Trash2 size={15} aria-hidden="true" />
    </button>
  );
}
/** One line that opens to its details. */
function Card({
  name,
  detail,
  open,
  toggle,
  remove,
  children,
}: {
  name: string;
  detail: string;
  open: boolean;
  toggle: () => void;
  remove: () => void;
  children: ReactNode;
}) {
  return (
    <li className="pc-card" data-open={open || undefined}>
      <div className="pc-card-head">
        <button
          type="button"
          className="pc-card-toggle"
          aria-expanded={open}
          onClick={toggle}
        >
          <ChevronDown size={16} aria-hidden="true" />
          <span>
            <strong>{name}</strong>
            {detail && <small>{detail}</small>}
          </span>
        </button>
        <Remove label={`Take ${name} off`} onClick={remove} />
      </div>
      {open && <div className="pc-card-body">{children}</div>}
    </li>
  );
}

function ItemFields({
  item,
  draft,
  line,
  set,
  change,
  locked,
}: {
  item: AmsItem;
  draft: ContentsDraft;
  line: string;
  set: (draft: ContentsDraft) => void;
  change: (
    patch: Partial<Pick<AmsPolicyItem, "name" | "address" | "values">>,
  ) => void;
  locked: string;
}) {
  const { kind, name, address, values } = item.data;
  const named = NAMED[kind];
  const placed = PLACED[kind];
  const coverages = itemCoverages(line, kind).map((coverage) => (
    <label key={coverage}>
      {coverage} deductible
      <input
        maxLength={500}
        placeholder="None"
        value={itemDeductible(draft, item.id, coverage)}
        onChange={(e) =>
          set(setItemDeductible(draft, item.id, coverage, e.target.value))
        }
        onBlur={(e) =>
          asAmount(e.target.value, (deductible) =>
            set(setItemDeductible(draft, item.id, coverage, deductible)),
          )
        }
      />
    </label>
  ));
  if (locked)
    return (
      <>
        <p className="pc-note">{locked}</p>
        {coverages.length > 0 && (
          <div className="agency-field">
            <div className="account-exposure-fields">{coverages}</div>
          </div>
        )}
      </>
    );
  const where = placed && (
    <div className="agency-field">
      <span>{placed}</span>
      <AddressFields
        label={placed}
        value={address}
        set={(next) =>
          change({ address: { ...address, ...next } as typeof address })
        }
      />
    </div>
  );
  return (
    <>
      {kind !== "vehicle" && where}
      {named && (
        <label className="agency-field">
          <span>{named}</span>
          <input
            maxLength={500}
            value={name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
      )}
      <div className="agency-field">
        <FactFields
          specs={ITEM_FACTS[kind]}
          facts={values as Facts}
          set={(next) => change({ values: next })}
        >
          {coverages}
        </FactFields>
      </div>
      {kind === "vehicle" && where}
    </>
  );
}

function InterestFields({
  row,
  items,
  book,
  change,
}: {
  row: AmsPolicyInterest;
  items: AmsItem[];
  book: Book;
  change: (row: AmsPolicyInterest) => void;
}) {
  const id = useId();
  const holders = (
    (book.certificateholders || []) as AmsRecord<"certificateholders">[]
  ).filter((holder) => !holder.archivedAt);
  return (
    <>
      <div className="agency-field">
        <div className="account-exposure-fields">
          <label>
            Name
            <input
              maxLength={500}
              list={holders.length ? `${id}-holders` : undefined}
              autoComplete="off"
              value={row.name}
              onChange={(e) => {
                const name = e.target.value;
                const holder = holders.find(({ data }) => data.name === name);
                change({
                  ...row,
                  name,
                  // A saved certificate holder brings its address.
                  ...(holder &&
                    !row.address.line1 && {
                      address: holder.data.address,
                      email: row.email || holder.data.email,
                    }),
                });
              }}
            />
            <datalist id={`${id}-holders`}>
              {holders.map((holder) => (
                <option key={holder.id} value={holder.data.name} />
              ))}
            </datalist>
          </label>
          <label>
            Interest
            <select
              value={row.type}
              onChange={(e) =>
                change({ ...row, type: e.target.value as AmsInterestType })
              }
            >
              {Object.entries(AMS_INTEREST_TYPES).map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Loan, lease or contract number
            <input
              maxLength={500}
              value={row.reference}
              onChange={(e) => change({ ...row, reference: e.target.value })}
            />
          </label>
          <label>
            Email
            <input
              type="email"
              maxLength={254}
              value={row.email}
              onChange={(e) => change({ ...row, email: e.target.value })}
            />
          </label>
        </div>
      </div>
      <div className="agency-field">
        <span>Address</span>
        <AddressFields
          label={`${row.name || "Interest"} address`}
          value={row.address}
          set={(next) =>
            change({
              ...row,
              address: { ...row.address, ...next } as typeof row.address,
            })
          }
        />
      </div>
      <AppliesTo row={row} items={items} change={change} open />
    </>
  );
}

/** Which of the policy's items a coverage or interest is for. */
function AppliesTo<R extends { exposureIds?: string[] }>({
  row,
  items,
  change,
  open = false,
}: {
  row: R;
  items: AmsItem[];
  change: (row: R) => void;
  open?: boolean;
}) {
  const choices = items.filter(
    (item) =>
      coverable([item]).length > 0 || row.exposureIds?.includes(item.id),
  );
  // With one item there is nothing to tell apart.
  if (choices.length < 2 && !row.exposureIds) return null;
  return (
    <details className="pc-applies" open={open || undefined}>
      <summary>
        Applies to <strong>{appliesText(row, items)}</strong>
      </summary>
      <div role="group" aria-label="Applies to">
        <label>
          <input
            type="checkbox"
            checked={!row.exposureIds}
            onChange={() => change(toggleApplies(row, null))}
          />
          Whole policy
        </label>
        {choices.map((item) => (
          <label key={item.id}>
            <input
              type="checkbox"
              checked={row.exposureIds?.includes(item.id) ?? false}
              onChange={() => change(toggleApplies(row, item.id))}
            />
            {itemLabel(item)}
          </label>
        ))}
      </div>
    </details>
  );
}

/** What the account already has that isn't on this policy. */
function Existing({
  items,
  others,
  add,
}: {
  items: Exposure[];
  others: Exposure[];
  add: (ids: string[]) => void;
}) {
  const id = useId();
  const listed = items.length ? items : others;
  if (!listed.length) return null;
  const few = items.length > 0 && items.length <= 8;
  return (
    <div className="pc-existing">
      <span id={`${id}-label`}>Already on this account</span>
      {few ? (
        <div
          className="pc-actions"
          role="group"
          aria-labelledby={`${id}-label`}
        >
          {items.map((item) => (
            <Add key={item.id} onClick={() => add([item.id])}>
              {itemLabel(item)}
            </Add>
          ))}
          {items.length > 1 && (
            <Add onClick={() => add(items.map((item) => item.id))}>
              Add all {items.length}
            </Add>
          )}
        </div>
      ) : (
        <div className="pc-pick">
          <Picker
            id={`${id}-pick`}
            label="Already on this account"
            value={null}
            options={listed.map((item) => ({
              id: item.id,
              label: itemLabel(item),
              detail: detail(item) || ITEM_WORDS[item.data.kind].many,
            }))}
            onChange={(picked) => picked && add([picked])}
            placeholder="Choose one to add"
          />
          {items.length > 0 && (
            <Add onClick={() => add(items.map((item) => item.id))}>
              Add all {items.length}
            </Add>
          )}
        </div>
      )}
    </div>
  );
}

function Forms({
  id,
  forms,
  set,
}: {
  id: string;
  forms: AmsPolicyForm[];
  set: (forms: AmsPolicyForm[]) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const found = text ? parseForms(text) : [];
  const change = (index: number, changes: Partial<AmsPolicyForm>) =>
    set(forms.with(index, { ...forms[index], ...changes }));
  return (
    <Section title="Policy forms and endorsements">
      {forms.map((form, index) => {
        const called = form.number || `form ${index + 1}`;
        return (
          <div className="pc-form agency-field" key={index}>
            <input
              aria-label={`Form number ${index + 1}`}
              placeholder="Number"
              maxLength={500}
              value={form.number}
              onChange={(e) => change(index, { number: e.target.value })}
            />
            <input
              aria-label={`Edition of ${called}`}
              placeholder="Edition"
              maxLength={40}
              value={form.edition}
              onChange={(e) => change(index, { edition: e.target.value })}
            />
            <input
              aria-label={`Title of ${called}`}
              placeholder="Title"
              maxLength={500}
              value={form.title}
              onChange={(e) => change(index, { title: e.target.value })}
            />
            <Remove
              label={`Remove ${called}`}
              onClick={() => set(forms.filter((_, i) => i !== index))}
            />
          </div>
        );
      })}
      {text === null ? (
        <div className="pc-actions">
          <Add
            onClick={() =>
              set([...forms, { number: "", edition: "", title: "" }])
            }
          >
            Add a form
          </Add>
          <Add onClick={() => setText("")}>Paste a list</Add>
        </div>
      ) : (
        <div className="agency-field">
          <label htmlFor={`${id}-paste`}>
            Paste the forms schedule, one form a line
          </label>
          <textarea
            id={`${id}-paste`}
            autoFocus
            rows={5}
            maxLength={40_000}
            value={text}
            placeholder="Number, edition and title"
            onChange={(e) => setText(e.target.value)}
          />
          <div className="pc-actions">
            <button
              type="button"
              className="agency-button"
              disabled={!found.length}
              onClick={() => {
                set([...forms, ...found].slice(0, 200));
                setText(null);
              }}
            >
              {found.length
                ? `Add ${found.length} form${found.length === 1 ? "" : "s"}`
                : "Add forms"}
            </button>
            <button
              type="button"
              className="agency-button quiet"
              onClick={() => setText(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </Section>
  );
}

/** What a saved policy covers, to read. */
export function ContentsView({
  contents,
  items,
  open,
  certificate,
}: {
  contents: {
    coverages: AmsCoverage[];
    interests?: AmsPolicyInterest[];
    forms?: AmsPolicyForm[];
  };
  /** The items it lists, in its order. */
  items: AmsItem[];
  open?: (item: AmsItem) => void;
  /** Starts a certificate request for someone with an interest. */
  certificate?: (interest: AmsPolicyInterest) => void;
}) {
  const { coverages, interests = [], forms = [] } = contents;
  const priced = coverages.some((row) => row.premiumCents !== undefined);
  const itemized = coverages.some((row) => row.exposureIds);
  return (
    <div className="pc pc-view">
      {coverages.length > 0 && (
        <Section title="Coverages">
          <div className="pc-table">
            <table data-narrow="stack">
              <thead>
                <tr>
                  <th>Coverage</th>
                  <th>Limit</th>
                  <th>Deductible</th>
                  {priced && <th>Premium</th>}
                </tr>
              </thead>
              <tbody>
                {coverages.map((row, index) => (
                  <tr key={index}>
                    <td>
                      <strong>{row.name}</strong>
                      {itemized && <small>{appliesText(row, items)}</small>}
                      {row.notes && <small>{row.notes}</small>}
                    </td>
                    <td data-label="Limit">{row.limit || "—"}</td>
                    <td data-label="Deductible">{row.deductible || "—"}</td>
                    {priced && (
                      <td data-label="Premium">
                        {row.premiumCents === undefined
                          ? "—"
                          : money(row.premiumCents)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
      {KINDS.map((kind) => {
        const rows = items.filter((item) => item.data.kind === kind);
        return (
          rows.length > 0 && (
            <Section key={kind} title={ITEM_WORDS[kind].many}>
              <ul className="pc-lines">
                {rows.map((item) => (
                  <li key={item.id}>
                    <span>
                      {open ? (
                        <button
                          type="button"
                          className="account-text-button"
                          onClick={() => open(item)}
                        >
                          {itemLabel(item)}
                        </button>
                      ) : (
                        <strong>{itemLabel(item)}</strong>
                      )}
                      {detail(item) && <small>{detail(item)}</small>}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )
        );
      })}
      {interests.length > 0 && (
        <Section title="Others with an interest">
          <ul className="pc-lines">
            {interests.map((row) => (
              <li key={row.id}>
                <span>
                  <strong>{row.name}</strong>
                  <small>
                    {[
                      AMS_INTEREST_TYPES[row.type],
                      interestLine({ ...row, name: "" }, items),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
                {certificate && (
                  <button
                    type="button"
                    className="agency-button"
                    onClick={() => certificate(row)}
                  >
                    Request certificate
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {forms.length > 0 && (
        <Section title="Policy forms and endorsements">
          <ul className="pc-lines">
            {forms.map((form, index) => (
              <li key={index}>
                <span>
                  <strong>
                    {[form.number, form.edition && `(${form.edition})`]
                      .filter(Boolean)
                      .join(" ")}
                  </strong>
                  {form.title && <small>{form.title}</small>}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
