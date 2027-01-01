"use client";
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Loader2,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { FormError } from "@/components/ui/form-error";
import {
  amsCanWrite,
  amsPolicyStatusAt,
  AMS_DATA_SCHEMAS,
  AmsId,
  AmsIssuedPolicySchema,
  type AmsBuildingSchedule,
  commissionRemaining,
  wholeMonths,
} from "@openams/contracts";
import {
  fields,
  actionFields,
  actionLabel,
  correctable,
  issuedEvidence,
  type FieldSpec,
} from "./fields";
import { carrierNameOptions } from "./carrier-model";
import { accountingOf, shareOf } from "./producer-model";
import { directoryRate } from "./carrier-change-model";
import { addMonths, lineNames, renewalPlan } from "./sale-model";
import {
  AgencyRequestError,
  command,
  dateLabel,
  findAccount,
  human,
  request,
  recordTitle,
  singular,
  today,
  type AgencySession,
  type AmsRecord,
  type AmsKind,
  type AmsCommand,
  type Book,
} from "./model";

import { AddressFields } from "./address-fields";
import {
  accountItems,
  changedContents,
  CONTENT_FIELDS,
  contentsSummary,
  draftItems,
  finishContents,
  forAccount,
  startContents,
  type SavedContents,
} from "./contents-model";
import {
  closingNotes,
  nextTermStart,
  policiesSeen,
  renewalResult,
  withoutExpiring,
} from "./renewal-model";
import { ExposureFacts } from "./exposure-facts";
import { RentRollFields } from "./rent-roll";
import { ContentsEditor } from "./policy-contents";
import {
  accountDuplicateCandidates,
  canonicalIds,
  sameAccount,
} from "./account-identity-model";
import { DOCUMENT_TYPES, useFileTypes } from "../photo-types";
import { originalsForTerm } from "./servicing-model";
import { HistoryStatus, useAccountHistory } from "./history";
import { Choice, Picker, initialsOf, type PickerOption } from "./picker";
import { searchName } from "./search-text";

export interface EditIntent {
  kind: AmsKind;
  record?: AmsRecord;
  action?: AmsCommand["action"];
  accountId?: string;
  initial?: Record<string, unknown>;
  servicing?: AmsRecord<"services">;
}
type Values = Record<string, unknown>;

const plusDays = (date: string, days: number) => {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
};
/** Fields cleared when the account changes: they point at that account's records. */
const accountLinked = [
  "policyId",
  "policyIds",
  "documentId",
  "documentIds",
  "sourceDocumentId",
  "supersedesId",
  "serviceId",
];
const shareNote =
  "Applies to this transaction only, in place of the producer’s rate. Leave the producer empty if nobody is paid for it.";
const actionNotes: Record<string, string> = {
  "commission.allocate": shareNote,
  "invoice.allocate": shareNote,
  "policy.returnPremium":
    "Records what the carrier gives back for this cancelled term. A direct-bill policy expects its commission back too. For an agency-billed policy, create the client's return from Financials.",
  "commission.settle":
    "Changes what is still expected from the carrier. The original expected amount and your reason stay on the transaction. No money moves.",
  "payment.reverse":
    "Takes the whole payment back, on every invoice it settled, for example when a check is returned. No money is moved.",
  "policy.correct":
    "Fixes what was entered here. Nothing is sent to the carrier. If the carrier changed the policy, record an endorsement, a cancellation or the next term instead. Commission still expected follows the corrected policy. Commission already received stays as posted. A policy moved to another account leaves its files behind and takes a copy of its vehicles, drivers and property.",
  "policy.renew":
    "Adds the next term as a draft that covers what this term does. Premiums for single coverages are left for you to enter. Edit the draft if the renewal reads differently, then record it as issued. Nothing is bound or sent to the carrier.",
  "policy.void":
    "Takes a policy that should not have been entered out of your book and frees its number. Its history stays. Expected commission and draft invoices go with it. This does not cancel anything with the carrier and can't be undone: add the policy again if you need it.",
};
/** Company-only fields, hidden while an account is a person. */
const businessOnly = ["legalName", "dba", "industry", "naics"];

function starting(intent: EditIntent, book: Book): Values {
  if (intent.action && intent.action !== "update") {
    const d = intent.record?.data as Values | undefined;
    if (intent.action === "policy.correct" && d) return { ...d };
    if (intent.action === "renewal.close" && d)
      return renewalResult(book, intent.record as AmsRecord<"renewals">);
    if (intent.action === "certificate.issue" && d?.documentId)
      return { documentId: d.documentId };
    // A posting belongs to the month of its invoice, unless that month is closed.
    if (intent.action === "invoice.post" && d) {
      const issued = String(d.issueDate);
      const closed = accountingOf(book)?.data.closedThrough ?? "";
      return issued <= today() && issued > closed ? { date: issued } : {};
    }
    if (intent.action?.endsWith(".allocate") && intent.record) {
      const { producerId, shareBps } = shareOf(
        book,
        intent.record as AmsRecord<"commissions"> | AmsRecord<"invoices">,
      );
      return { producerId, producerShareBps: shareBps };
    }
    if (intent.action === "commission.receive" && d)
      return {
        amountCents: commissionRemaining(
          d as AmsRecord<"commissions">["data"],
        ),
      };
    if (intent.action === "policy.returnPremium" && d)
      return { returnPremiumCents: d.returnPremiumCents };
    if (intent.action === "policy.endorse" && d)
      return {
        effectiveDate:
          intent.servicing?.data.postBind?.request?.effectiveDate ??
          // Never before the term itself begins.
          (String(d.effectiveDate) > today() ? d.effectiveDate : undefined),
      };
    return intent.initial || {};
  }
  return {
    ...(intent.kind === "notes"
      ? { occurredAt: new Date().toISOString() }
      : {}),
    ...(intent.record?.data || {}),
    ...(intent.accountId ? { accountId: intent.accountId } : {}),
    ...intent.initial,
  };
}
function defaults(specs: FieldSpec[], initial: Values, timeZone?: string) {
  const result = { ...initial };
  for (const spec of specs)
    if (result[spec.key] === undefined) {
      if (spec.default !== undefined) {
        result[spec.key] = spec.default;
        continue;
      }
      // Money starts blank: a required amount must be typed, an optional one falls
      // back to the schema's zero.
      result[spec.key] = ["money", "signedMoney", "percent"].includes(
        spec.type || "",
      )
        ? undefined
        : spec.type === "date"
          ? spec.required
            ? today(timeZone)
            : null
          : spec.type === "select"
            ? spec.options?.[0] || ""
            : spec.type === "check"
              ? false
              : ["member", "account", "policy", "document"].includes(
                    spec.type || "",
                  )
                ? null
                : [
                      "policies",
                      "documents",
                      "lines",
                      "tags",
                    ].includes(spec.type || "")
                  ? []
                  : ["address", "facts"].includes(spec.type || "")
                    ? {}
                    : "";
    }
  return result;
}

/** How a linked record reads in a dropdown or checklist. */
function recordOption(record: AmsRecord): PickerOption {
  const d = record.data as Values;
  if (record.kind === "accounts") {
    const address = (d.address || {}) as Values;
    const place = [address.city, address.state].filter(Boolean).join(", ");
    return {
      id: record.id,
      label: String(d.name),
      detail: [
        human(String(d.type || "business")),
        place,
        d.status !== "active" ? human(String(d.status || "")) : "",
      ]
        .filter(Boolean)
        .join(" · "),
      keywords: [d.legalName, d.dba, d.email, d.phone]
        .filter(Boolean)
        .join(" "),
    };
  }
  if (record.kind === "policies")
    return {
      id: record.id,
      label: [d.line, d.number].filter(Boolean).join(" · "),
      detail: [d.carrier, `Expires ${dateLabel(d.expirationDate)}`]
        .filter(Boolean)
        .join(" · "),
    };
  if (record.kind === "documents")
    return {
      id: record.id,
      label: recordTitle(record),
      detail: [human(String(d.category || "")), dateLabel(record.createdAt)]
        .filter(Boolean)
        .join(" · "),
    };
  return { id: record.id, label: recordTitle(record) };
}

export function AgencyEditor({
  intent,
  book,
  session,
  close,
  saved,
  refresh,
  openAccount,
}: {
  intent: EditIntent;
  book: Book;
  session: AgencySession;
  close: () => void;
  saved: (records: AmsRecord[]) => void;
  /** Reads the agency's records again. */
  refresh: (loaded: (book: Book) => void) => Promise<void>;
  /** Leaves the dialog for an account: a search match, or one just created. */
  openAccount?: (id: string) => void;
}) {
  const fileTypes = useFileTypes(DOCUMENT_TYPES);
  const action = intent.action || (intent.record ? "update" : "create");
  const scopedAccount = book.accounts?.find(
    (account) => account.id === intent.accountId,
  );
  const upload = intent.kind === "documents";
  const adding = intent.kind === "policies" && action === "create";
  // A draft invoice never reached the books, so voiding it needs no date.
  const unposted =
    action === "invoice.void" &&
    (intent.record as AmsRecord<"invoices">).data.status === "draft";
  // Most policies are added once the carrier has issued them.
  const [issued, setIssued] = useState(adding);
  const specs = upload
    ? ([
        { key: "accountId", label: "Account", type: "account", required: true },
        { key: "policyId", label: "Policy term", type: "policy" },
        {
          key: "category",
          label: "Document category",
          type: "select",
          required: true,
          options: [
            "policy",
            "endorsement",
            "application",
            "certificate",
            "claims",
            "billing",
            "correspondence",
            "other",
          ],
        },
        { key: "supersedesId", label: "Replaces document", type: "document" },
        { key: "description", label: "Description", type: "long" },
      ] as FieldSpec[])
    : action === "create" || action === "update"
      ? fields[intent.kind].filter(
          (field) =>
            !(
              action === "create" &&
              ["stage", "status"].includes(field.key) &&
              intent.kind !== "accounts" &&
              intent.kind !== "claims"
            ),
        )
      : action === "policy.correct"
        ? correctable(session.actor.role)
        : unposted
          ? []
          : actionFields[action] || [];
  if (adding && issued) specs.push(...issuedEvidence);
  const has = (key: string) => specs.some((spec) => spec.key === key);
  // Keep the suggested dates and premium together until the user reloads.
  const renewalFor = (record?: AmsRecord) =>
    action === "policy.renew"
      ? nextTermStart(book, record as AmsRecord<"policies">)
      : null;
  const [renewal, setRenewal] = useState(() => renewalFor(intent.record));
  const [values, setValues] = useState(() => {
    const initial = defaults(
      specs,
      {
        ...(action === "create" &&
        session.defaultOwnerId &&
        session.members.some(
          (m) =>
            m.id === session.defaultOwnerId && m.active && m.role !== "viewer",
        )
          ? intent.kind === "accounts"
            ? { serviceOwnerId: session.defaultOwnerId }
            : specs.some((s) => s.key === "ownerId")
              ? { ownerId: session.defaultOwnerId }
              : {}
          : {}),
        ...(renewal?.values ?? starting(intent, book)),
      },
      session.timeZone,
    );
    // A new policy term runs a year unless someone says otherwise.
    if (
      adding &&
      typeof initial.effectiveDate === "string" &&
      !intent.initial?.expirationDate
    )
      initial.expirationDate = addMonths(initial.effectiveDate, 12);
    return adding ? { ...initial, ...known(initial) } : initial;
  });
  /** What the account and the carrier directory already say about a new policy. */
  function known(policy: Values) {
    const producer = (
      findAccount(book, String(policy.accountId || "")) as
        | AmsRecord<"accounts">
        | undefined
    )?.data.producerId;
    return {
      producerId:
        session.members.find((m) => m.active && m.id === producer)?.id || null,
      commissionBps:
        directoryRate(
          book,
          String(policy.carrier || ""),
          "newCommissionBps",
        ) ?? undefined,
    };
  }
  const touched = useRef(new Set<string>());
  const form = useRef<HTMLFormElement>(null);
  // A new account starts with a search of the book, so the same client isn't added twice.
  const [lookup, setLookup] = useState(
    action === "create" &&
      intent.kind === "accounts" &&
      !intent.initial?.name &&
      Boolean(book.accounts?.length),
  );
  // Leaving the search lands in the form on the first field still to fill.
  const searched = useRef(false);
  useEffect(() => {
    if (lookup) {
      searched.current = true;
      return;
    }
    if (!searched.current) return;
    const inputs = [
      ...(form.current?.querySelectorAll<HTMLInputElement>(
        "input[id^='agency-field-']:not([type=checkbox])",
      ) || []),
    ];
    (inputs.find((input) => !input.value) || inputs[0])?.focus();
  }, [lookup]);
  const [current, setCurrent] = useState(intent.record);
  // A person decides how a renewal ended by the book as they opened it here. What someone
  // else changes meanwhile comes with Reload, never by itself.
  const deciding = action === "renewal.close";
  const [seen, setSeen] = useState(book);
  const [reason, setReason] = useState("");
  const [reviewedRequest, setReviewedRequest] = useState(false);
  const [discrepancy, setDiscrepancy] = useState("");
  const linkedRequest = intent.servicing?.data.postBind?.request;
  const changedDate =
    linkedRequest && linkedRequest.effectiveDate !== values.effectiveDate;
  // What a policy covers is typed as one part, whatever the action does with it.
  const holdsContents =
    intent.kind === "policies" &&
    ["create", "update", "policy.correct", "policy.endorse"].includes(action);
  const [contents, setContents] = useState(() =>
    startContents({
      ...(intent.record?.data as SavedContents),
      ...(intent.initial as SavedContents),
    }),
  );
  const [showContents, setShowContents] = useState(
    action === "update" || Boolean(intent.initial?.coverages),
  );
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const pending = useRef<{ fingerprint: string; id: string } | null>(null);
  const accountId =
    typeof values.accountId === "string"
      ? values.accountId
      : intent.accountId ||
        (current && "accountId" in current.data
          ? current.data.accountId
          : null);
  const lifecycle = action !== "create" && action !== "update";
  const items = useMemo(() => accountItems(book, accountId), [book, accountId]);
  // A corrected account takes copies of what the policy covers as it is.
  const moving =
    action === "policy.correct" &&
    current?.kind === "policies" &&
    !sameAccount(book, String((current.data as Values).accountId), accountId);
  const title = upload
    ? "Upload document"
    : lifecycle
      ? actionLabel(action, intent.initial)
      : `${current ? "Edit" : "New"} ${singular[intent.kind]}`;

  // New records keep optional fields folded away; edits show everything.
  const folds = action === "create" && !upload;
  const visible = specs.filter(
    (spec) =>
      !(
        intent.accountId &&
        spec.key === "accountId" &&
        action !== "policy.correct"
      ) &&
      !(
        action === "policy.renew" &&
        ["taxCents", "feeCents"].includes(spec.key) &&
        !(current?.data as Values)[spec.key]
      ) &&
      !(
        intent.kind === "accounts" &&
        values.type === "person" &&
        businessOnly.includes(spec.key)
      ),
  );
  const essentials = folds ? visible.filter((spec) => !spec.more) : visible;
  const extras = folds ? visible.filter((spec) => spec.more) : [];
  const [showMore, setShowMore] = useState(() =>
    extras.some((spec) => intent.initial?.[spec.key] !== undefined),
  );

  const duplicates = useMemo(
    () =>
      intent.kind === "accounts" && action === "create" && !lookup
        ? accountDuplicateCandidates(
            {
              id: "draft",
              kind: "accounts",
              data: values,
            } as unknown as AmsRecord<"accounts">,
            book,
          ).slice(0, 2)
        : [],
    [intent.kind, action, lookup, values, book],
  );

  function setField(key: string, value: unknown) {
    if (linkedRequest) {
      setReviewedRequest(false);
      if (key === "effectiveDate") setDiscrepancy("");
    }
    touched.current.add(key);
    if (key === "accountId" && adding)
      setContents((draft) =>
        forAccount(draft, accountItems(book, value as string | null)),
      );
    setValues((previous) => {
      const next: Values = { ...previous, [key]: value };
      if (key === "accountId")
        for (const linked of accountLinked)
          if (linked in previous)
            next[linked] = linked.endsWith("Ids") ? [] : null;
      // The expiration follows the effective date until someone sets it.
      if (
        intent.kind === "policies" &&
        action !== "policy.correct" &&
        key === "effectiveDate" &&
        typeof value === "string" &&
        value &&
        has("expirationDate") &&
        !touched.current.has("expirationDate")
      ) {
        if (renewal) {
          const { effectiveDate, expirationDate } = renewal.values;
          const months = wholeMonths(effectiveDate, expirationDate);
          next.expirationDate = months
            ? addMonths(value, months)
            : plusDays(
                value,
                (Date.parse(expirationDate) - Date.parse(effectiveDate)) / 86_400_000,
              );
        } else next.expirationDate = addMonths(value, 12);
      }
      // The account names the producer and the carrier directory the rate.
      if (adding && (key === "accountId" || key === "carrier")) {
        const follows = key === "carrier" ? "commissionBps" : "producerId";
        if (!touched.current.has(follows)) next[follows] = known(next)[follows];
      }
      // A renewal is due when the first of its expiring terms ends.
      if (
        intent.kind === "renewals" &&
        key === "policyIds" &&
        Array.isArray(value) &&
        has("expirationDate") &&
        !touched.current.has("expirationDate")
      ) {
        const first = (book.policies || [])
          .filter((policy) => value.includes(policy.id))
          .map((policy) => String((policy.data as Values).expirationDate || ""))
          .filter(Boolean)
          .sort()[0];
        if (first) next.expirationDate = first;
      }
      return next;
    });
  }

  function startFrom(query: string) {
    const text = query.trim();
    const digits = text.replace(/\D/g, "");
    setValues((previous) => ({
      ...previous,
      ...(text.includes("@")
        ? { email: text }
        : digits.length >= 7 && /^[\d\s()+.-]+$/.test(text)
          ? { phone: text }
          : { name: text }),
    }));
    setLookup(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setStale(false);
    let data = { ...values };
    // Coverage changes are explicit. A premium-only endorsement must not carry
    // a snapshot that could replace coverage details when applied later.
    let covered: AmsCommand["items"];
    if (
      holdsContents &&
      !moving &&
      (action !== "policy.endorse" || showContents)
    ) {
      const finished = finishContents(contents, items);
      if ("problem" in finished) {
        setShowContents(true);
        setError(finished.problem);
        return;
      }
      data = {
        ...data,
        ...changedContents(
          finished.contents,
          (current?.data || {}) as SavedContents,
        ),
      };
      if (finished.items.length) covered = finished.items;
    }
    if (action === "policy.endorse" && intent.servicing) {
      data.serviceRequest = {
        id: intent.servicing.id,
        version: intent.servicing.version,
        reviewed: reviewedRequest,
        discrepancy: changedDate ? discrepancy : "",
      };
    }
    // The next term keeps this one's taxes and fees unless it is given others. An empty box is none.
    if (action === "policy.renew")
      data = { ...data, taxCents: data.taxCents ?? 0, feeCents: data.feeCents ?? 0 };
    if (deciding)
      data.policies = policiesSeen(seen, [
        ...(current as AmsRecord<"renewals">).data.policyIds,
        ...((data.replacementPolicyIds as string[] | undefined) ?? []),
      ]);
    const correcting = action === "policy.correct" && current;
    const recording = adding && issued;
    if (adding && !issued)
      for (const { key } of issuedEvidence) delete data[key];
    if ((!lifecycle && !upload) || correcting) {
      const parsed = (
        recording
          ? AmsIssuedPolicySchema.extend({ accountId: AmsId }).strict()
          : AMS_DATA_SCHEMAS[intent.kind]
      ).safeParse(correcting ? { ...current.data, ...data } : data);
      if (!parsed.success) {
        setError(
          parsed.error.issues
            .map((issue) => `${human(issue.path.join(" "))}: ${issue.message}`)
            .slice(0, 3)
            .join(" · "),
        );
        return;
      }
      data = parsed.data;
    }
    if (correcting) {
      // Send only what was corrected: the rest may not be this person's to change.
      const before = current.data as Values;
      data = Object.fromEntries(
        [...specs.map(({ key }) => key), ...CONTENT_FIELDS]
          .map((key) => [key, data[key]] as const)
          .filter(
            ([key, value]) =>
              JSON.stringify(value ?? null) !==
              JSON.stringify(before[key] ?? null),
          ),
      );
      if (!Object.keys(data).length && !covered) {
        setError("Change at least one detail first.");
        return;
      }
    }
    if (upload && !file) {
      setError("Choose a document to upload.");
      return;
    }
    const open = specs.find(
      ({ key, type, required }) => type === "select" && required && !values[key],
    );
    if (open) {
      setError(`${open.label}: choose one first.`);
      return;
    }
    const fingerprint = JSON.stringify({
      action: recording ? "policy.add" : action,
      data,
      covered,
      reason,
      file: file ? [file.name, file.size, file.lastModified] : null,
    });
    if (!pending.current || pending.current.fingerprint !== fingerprint)
      pending.current = { fingerprint, id: crypto.randomUUID() };
    setBusy(true);
    try {
      let records: AmsRecord[];
      if (upload) {
        const query = new URLSearchParams({
          commandId: pending.current.id,
          category: String(values.category),
          description: String(values.description || ""),
        });
        for (const key of ["policyId", "supersedesId"])
          if (values[key]) query.set(key, String(values[key]));
        const result = await request<{ records: AmsRecord[] }>(
          `accounts/${values.accountId}/documents?${query}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              "x-file-name": encodeURIComponent(file!.name),
            },
            body: file,
          },
        );
        records = result.records;
      } else {
        const result = await command({
          id: pending.current.id,
          action: recording ? "policy.add" : action,
          kind: intent.kind,
          ...(current
            ? { recordId: current.id, expectedVersion: current.version }
            : {}),
          data,
          ...(covered && { items: covered }),
          reason,
        });
        records = result.records;
      }
      saved(records);
      close();
      // A new account opens straight away, ready for its people and policies.
      const created =
        action === "create" && intent.kind === "accounts"
          ? records.find((record) => record.kind === "accounts")
          : undefined;
      if (created) openAccount?.(created.id);
    } catch (failure) {
      const isUncertain =
        !(failure instanceof AgencyRequestError) || failure.status >= 500;
      setUncertain(isUncertain);
      setStale(
        failure instanceof AgencyRequestError &&
          failure.code === "stale_record",
      );
      setError(failure instanceof Error ? failure.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    if (!current) return;
    setBusy(true);
    try {
      const result = await request<{ record: AmsRecord }>(
        `records/${current.kind}/${current.id}`,
      );
      const latest = deciding
        ? await new Promise<Book>((loaded, failed) =>
            refresh(loaded).then(() => failed(new Error("Reload failed."))),
          )
        : book;
      setSeen(latest);
      setCurrent(result.record);
      setReviewedRequest(false);
      setDiscrepancy("");
      const nextTerm = renewalFor(result.record);
      setRenewal(nextTerm);
      if (nextTerm) touched.current.delete("expirationDate");
      setValues(
        defaults(
          specs,
          nextTerm?.values ?? starting({ ...intent, record: result.record }, latest),
          session.timeZone,
        ),
      );
      pending.current = null;
      setContents(startContents(result.record.data as SavedContents));
      setShowContents(action === "update");
      setStale(false);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Reload failed.");
    } finally {
      setBusy(false);
    }
  }
  const renderField = (spec: FieldSpec) => {
    if (intent.kind === "exposures" && spec.key === "values")
      return (
        <Fragment key={spec.key}>
          <ExposureFacts
            kind={String(values.kind || "location")}
            value={values.values}
            set={(value) => setField("values", value)}
          />
          {values.kind === "building" ? (
            <RentRollFields
              name={String(values.name ?? "")}
              street={String((values.address as Values | undefined)?.line1 ?? "")}
              facts={values.values}
              schedule={values.buildingSchedule as AmsBuildingSchedule | undefined}
              set={(value) => setField("buildingSchedule", value)}
            />
          ) : values.buildingSchedule ? (
            <p className="agency-span" role="alert">
              Switch back to Building and clear its schedule before changing the exposure type.
            </p>
          ) : null}
        </Fragment>
      );
    return (
      <Field
        key={spec.key}
        kind={intent.kind}
        spec={
          intent.kind === "accounts" &&
          spec.key === "name" &&
          values.type === "person"
            ? { ...spec, label: "Full name" }
            : spec
        }
        value={values[spec.key]}
        set={(value) => setField(spec.key, value)}
        book={
          linkedRequest && current && spec.key === "sourceDocumentId"
            ? {
                ...book,
                documents: originalsForTerm(book, current.id, "endorsement"),
              }
            : deciding && current
              ? withoutExpiring(seen, current as AmsRecord<"renewals">)
              : book
        }
        session={session}
        accountId={accountId || undefined}
        quickDates={action === "create"}
        term={
          (adding || action === "policy.renew") &&
          typeof values.effectiveDate === "string"
            ? values.effectiveDate
            : undefined
        }
      />
    );
  };
  const notes =
    deciding && current
      ? closingNotes(seen, current as AmsRecord<"renewals">)
      : [];
  const later =
    action === "policy.endorse" &&
    String(values.effectiveDate || "") > today(session.timeZone);
  const contentsPart = holdsContents && (
    <div className="agency-span agency-contents">
      <button
        type="button"
        className="agency-more-toggle"
        aria-expanded={showContents && !moving}
        disabled={moving}
        onClick={() => {
          setReviewedRequest(false);
          setShowContents((open) => !open);
        }}
      >
        <ChevronDown size={16} aria-hidden="true" />
        {action === "policy.endorse"
          ? "This changes what the policy covers"
          : "What it covers"}
        <small>
          {moving
            ? "Copied to the other account as it is now"
            : showContents
              ? ""
              : action === "policy.endorse"
                ? "Coverages, vehicles, drivers, property, lienholders"
                : contentsSummary(contents, draftItems(contents, items)) ||
                  "Coverages, vehicles, drivers, property, lienholders"}
        </small>
      </button>
      {showContents && !moving && (
        <>
          {action === "policy.endorse" && (
            <p className="agency-contents-note">
              Make the policy read as it does after the endorsement. Close this
              again to leave it unchanged.
            </p>
          )}
          <ContentsEditor
            line={String(values.line || (current?.data as Values)?.line || "")}
            draft={contents}
            set={(next) => {
              setReviewedRequest(false);
              setContents(next);
            }}
            saved={items}
            book={book}
            premiumCents={
              action === "policy.endorse"
                ? undefined
                : (values.premiumCents as number | undefined)
            }
            lockSaved={
              later
                ? "Its details can be changed on the day the endorsement takes effect. You can add or take off vehicles, drivers and property now."
                : ""
            }
          />
        </>
      )}
    </div>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy && !uncertain) close();
      }}
    >
      <DialogContent
        className="agency-dialog"
        data-brand="openams"
        showClose={!busy && !uncertain}
        carried={
          intent.kind === "exposures" &&
          !busy &&
          !uncertain &&
          values.buildingSchedule !== (current?.data as Values | undefined)?.buildingSchedule
        }
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {lookup
              ? "Search your book first, so the same client isn't added twice."
              : current
                ? recordTitle(current)
                : intent.accountId
                  ? `For ${scopedAccount ? recordTitle(scopedAccount) : "this account"}`
                  : upload
                    ? "Keep original files with the account. Uploads are immutable and can be superseded."
                    : "Saved to your agency workspace, with ownership and change history."}
          </DialogDescription>
        </DialogHeader>
        {lookup ? (
          <AccountLookup
            book={book}
            initial={String(values.name || values.email || values.phone || "")}
            open={(id) => {
              close();
              openAccount?.(id);
            }}
            create={startFrom}
            cancel={close}
          />
        ) : (
          <form onSubmit={submit} ref={form}>
            <fieldset disabled={busy || uncertain} className="agency-form-grid">
              {linkedRequest && (
                <div className="agency-span sr-callout">
                  <strong>
                    Requested for {dateLabel(linkedRequest.effectiveDate)} ·{" "}
                    {linkedRequest.requestedBy}
                  </strong>
                  <p>{intent.servicing?.data.description}</p>
                  <p>
                    Check the carrier document first. Saving records a policy
                    change or schedules it for its effective date. Delivery is
                    tracked separately.
                  </p>
                </div>
              )}
              {notes.length > 0 && (
                <div className="agency-check-hint agency-span">
                  <strong>Check before you close it</strong>
                  {notes.map((note) => (
                    <p key={note}>{note}</p>
                  ))}
                </div>
              )}
              {intent.kind === "certificates" && !lifecycle && (
                <label className="agency-field agency-span">
                  <span>Related certificate service request</span>
                  <select
                    value={String(values.serviceId || "")}
                    onChange={(e) =>
                      setField("serviceId", e.target.value || null)
                    }
                  >
                    <option value="">No linked service request</option>
                    {(book.services || [])
                      .filter((r) => {
                        const d = r.data as AmsRecord<"services">["data"];
                        return (
                          d.accountId === values.accountId &&
                          d.type === "certificate" &&
                          d.status !== "completed" &&
                          !r.archivedAt
                        );
                      })
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {String((r.data as { title: string }).title)}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {intent.kind === "certificates" && !lifecycle && (
                <label className="agency-field agency-span">
                  <span>Saved certificate holder</span>
                  <select
                    aria-label="Saved certificate holder"
                    value={String(values.holderId || "")}
                    onChange={(e) => {
                      const holder = book.certificateholders?.find(
                        (r) => r.id === e.target.value,
                      ) as AmsRecord<"certificateholders"> | undefined;
                      setValues((previous) => ({
                        ...previous,
                        holderId: holder?.id || null,
                        ...(holder
                          ? {
                              holderName: holder.data.name,
                              holderAddress: holder.data.address,
                              holderEmail: holder.data.email,
                            }
                          : {}),
                      }));
                    }}
                  >
                    <option value="">
                      Enter holder details for this request
                    </option>
                    {(book.certificateholders || [])
                      .filter((r) => !r.archivedAt)
                      .map((h) => (
                        <option key={h.id} value={h.id}>
                          {String((h.data as { name: string }).name)}
                        </option>
                      ))}
                  </select>
                  <small>
                    Manage reusable holders from Certificates → Certificate
                    holders. Issued certificates retain their original holder
                    details.
                  </small>
                </label>
              )}
              {intent.kind === "accounts" &&
                action === "create" &&
                Boolean(book.accounts?.length) && (
                  <button
                    type="button"
                    className="agency-lookup-back agency-span"
                    onClick={() => setLookup(true)}
                  >
                    <ArrowLeft size={15} aria-hidden="true" />
                    Back to search
                  </button>
                )}
              {duplicates.length > 0 && (
                <div
                  className="agency-duplicate-hint agency-span"
                  role="status"
                >
                  <strong>Already in your book?</strong>
                  {duplicates.map(({ account, reasons }) => (
                    <span key={account.id}>
                      {account.data.name}
                      <small>{reasons.join(" · ")}</small>
                      {openAccount && (
                        <button
                          type="button"
                          onClick={() => {
                            close();
                            openAccount(account.id);
                          }}
                        >
                          Open
                          <ArrowRight size={14} aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
              {adding && (
                <div className="agency-field agency-span">
                  <label id="agency-policy-stage">Has the carrier issued it?</label>
                  <Choice
                    labelledBy="agency-policy-stage"
                    value={issued ? "issued" : "draft"}
                    options={[
                      { id: "issued", label: "Yes, it’s issued" },
                      { id: "draft", label: "Not yet, save a draft" },
                    ]}
                    onChange={(value) => setIssued(value === "issued")}
                  />
                </div>
              )}
              {essentials.map(renderField)}
              {contentsPart}
              {extras.length > 0 && (
                <button
                  type="button"
                  className="agency-more-toggle agency-span"
                  aria-expanded={showMore}
                  onClick={() => setShowMore((open) => !open)}
                >
                  <ChevronDown size={16} aria-hidden="true" />
                  {showMore ? "Fewer details" : "More details"}
                  {!showMore && (
                    <small>
                      {extras
                        .map((spec) => spec.label)
                        .slice(0, 3)
                        .join(", ")}
                      {extras.length > 3
                        ? ` and ${extras.length - 3} more`
                        : ""}
                    </small>
                  )}
                </button>
              )}
              {showMore && extras.map(renderField)}
              {upload && (
                <label className="agency-field agency-span">
                  <span>File · up to 20 MB</span>
                  <input
                    aria-label="Document file"
                    type="file"
                    accept={fileTypes}
                    required
                    onChange={(event) =>
                      setFile(event.target.files?.[0] || null)
                    }
                  />
                </label>
              )}
              {changedDate && (
                <label className="agency-field agency-span">
                  <span>How was the different effective date resolved?</span>
                  <input
                    name="discrepancy"
                    required
                    maxLength={500}
                    value={discrepancy}
                    onChange={(e) => {
                      setDiscrepancy(e.target.value);
                      setReviewedRequest(false);
                    }}
                  />
                </label>
              )}
              {linkedRequest && (
                <label
                  className="sr-check agency-span"
                  key={String(values.effectiveDate)}
                >
                  <input
                    type="checkbox"
                    name="reviewedRequest"
                    required
                    checked={reviewedRequest}
                    onChange={(e) => setReviewedRequest(e.target.checked)}
                  />
                  I checked the issued endorsement against the client’s
                  instructions and resolved any differences.
                </label>
              )}
              {lifecycle && (
                <label className="agency-field agency-span">
                  <span>Reason / working note</span>
                  <textarea
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    maxLength={2000}
                    rows={3}
                    required={values.accepted === true || [
                      "archive",
                      "restore",
                      "policy.endorse",
                      "policy.cancel",
                      "policy.reinstate",
                      "policy.correct",
                      "policy.void",
                      "renewal.close",
                      "task.reopen",
                      "certificate.void",
                      "certificate.reissue",
                      "invoice.void",
                      "payment.reverse",
                      "commission.allocate",
                      "invoice.allocate",
                      "commission.adjust",
                      "commission.settle",
                      "policy.returnPremium",
                      "journal.reverseCommission",
                      "policy.nonrenew",
                      "policyChange.apply",
                      "policyChange.review",
                      "policyChange.withdraw",
                      "policy.withdrawNonrenewal",
                    ].includes(action)}
                  />
                </label>
              )}
            </fieldset>
            {lifecycle && (
              <p className="agency-form-note">
                {(unposted
                  ? "Takes this draft out of use and gives its number back. It was never posted, so your books don’t change."
                  : actionNotes[action]) ??
                  (action.startsWith("policy.")
                    ? "Records carrier-confirmed activity. This action does not bind coverage or instruct a carrier."
                    : action.startsWith("payment.") ||
                        action === "commission.receive"
                      ? "Records a completed financial transaction. No money is moved."
                      : "The original record and every saved revision remain in the audit history.")}
              </p>
            )}
            {renewal && (
              <p className="agency-form-note">
                {renewal.note}
                {(values.effectiveDate !== renewal.values.effectiveDate ||
                  values.expirationDate !== renewal.values.expirationDate) &&
                  " Check the premium for the new dates."}
              </p>
            )}
            {adding && (
              <p className="agency-form-note">
                {issued
                  ? `Saves the policy as issued with its expected commission. ${renewalPlan(book, String(values.expirationDate || ""), today(session.timeZone))} Nothing is sent to the carrier.`
                  : "A draft isn’t in force. Record it as issued once the carrier confirms."}
              </p>
            )}
            <FormError message={error}>
              {stale && (
                <button type="button" onClick={reload} disabled={busy}>
                  Reload current record and discard these unsaved edits
                </button>
              )}
              {uncertain && (
                <p>
                  The result is unconfirmed. Retry this exact request; its
                  identifier prevents duplicate processing.
                </p>
              )}
            </FormError>
            <footer className="agency-form-footer">
              <button
                className="agency-button"
                type="button"
                onClick={close}
                disabled={busy || uncertain}
              >
                Cancel
              </button>
              <button
                className="agency-button primary"
                type="submit"
                disabled={busy || stale}
              >
                {busy ? (
                  <Loader2 className="agency-spin" size={16} />
                ) : upload ? (
                  <Upload size={16} />
                ) : null}
                {busy
                  ? "Saving…"
                  : uncertain
                    ? "Retry same request"
                    : lifecycle
                      ? title
                      : upload
                        ? "Upload document"
                        : current
                          ? "Save changes"
                          : `Add ${singular[intent.kind]}`}
              </button>
            </footer>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Step one of a new account: search accounts and their people by name, email or
 * phone. A match opens that account; otherwise the typed text starts the new one.
 */
function AccountLookup({
  book,
  initial,
  open,
  create,
  cancel,
}: {
  book: Book;
  initial: string;
  open: (id: string) => void;
  create: (query: string) => void;
  cancel: () => void;
}) {
  const [query, setQuery] = useState(initial);
  const [active, setActive] = useState(-1);
  const text = query.trim();
  const results = useMemo(() => {
    if (text.length < 2) return [];
    const finds = searchName(text);
    const canonical = canonicalIds(book);
    const accounts = new Map(
      ((book.accounts || []) as AmsRecord<"accounts">[])
        .filter((account) => !account.archivedAt && !account.data.consolidation)
        .map((account) => [account.id, account]),
    );
    const found = new Map<
      string,
      { account: AmsRecord<"accounts">; why: string }
    >();
    for (const account of accounts.values()) {
      const d = account.data;
      // Say why it matched when the reason isn't the name itself.
      if (finds(d.name, d.legalName, d.dba))
        found.set(account.id, { account, why: "" });
      else if (finds(d.email))
        found.set(account.id, { account, why: `Email: ${d.email}` });
      else if (finds(d.phone))
        found.set(account.id, { account, why: `Phone: ${d.phone}` });
    }
    for (const contact of (book.contacts || []) as AmsRecord<"contacts">[]) {
      const d = contact.data;
      const account = accounts.get(canonical(d.accountId) ?? "");
      if (!account || found.has(account.id)) continue;
      if (finds(d.name, d.email, d.phone, d.mobile))
        found.set(account.id, {
          account,
          why: `Contact: ${d.name}${d.title ? `, ${d.title}` : ""}`,
        });
    }
    return [...found.values()].slice(0, 6);
  }, [book, text]);
  const optionId = (index: number) => `account-lookup-${index}`;
  // The create row sits after the matches, so arrow keys reach it too.
  const last = text ? results.length : results.length - 1;

  return (
    <div className="agency-lookup">
      <div className="agency-lookup-search">
        <Search size={18} aria-hidden="true" />
        <input
          autoFocus
          role="combobox"
          aria-label="Search accounts"
          aria-expanded={Boolean(text)}
          aria-controls="account-lookup-results"
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          placeholder="Business or person, email or phone"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(-1);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => Math.min(last, index + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => Math.max(-1, index - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (active >= 0 && active < results.length)
                open(results[active].account.id);
              else if (text) create(text);
            }
          }}
        />
      </div>
      {text ? (
        <ul id="account-lookup-results" role="listbox" aria-label="Accounts">
          {results.length > 0 && (
            <li className="agency-lookup-label" role="presentation">
              Already in your book
            </li>
          )}
          {results.map(({ account, why }, index) => {
            const option = recordOption(account);
            return (
              <li
                key={account.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === active}
                data-active={index === active || undefined}
                onPointerMove={() => setActive(index)}
                onClick={() => open(account.id)}
              >
                <span className="agency-picker-avatar" aria-hidden="true">
                  {initialsOf(account.data.name)}
                </span>
                <span className="agency-picker-value">
                  {account.data.name}
                  <small>{why || option.detail}</small>
                </span>
                <span className="agency-lookup-open">
                  Open <ArrowRight size={14} aria-hidden="true" />
                </span>
              </li>
            );
          })}
          <li
            id={optionId(results.length)}
            role="option"
            aria-selected={active === results.length}
            data-active={active === results.length || undefined}
            className="agency-lookup-create"
            onPointerMove={() => setActive(results.length)}
            onClick={() => create(text)}
          >
            <span className="agency-picker-avatar" aria-hidden="true">
              <Plus size={16} />
            </span>
            <span className="agency-picker-value">
              New account for “{text}”
              <small>
                {results.length
                  ? "None of these? Start a new account."
                  : "Nothing in your book matches. Start a new account."}
              </small>
            </span>
          </li>
        </ul>
      ) : (
        <p className="agency-lookup-hint">
          Type a few letters of a business or person, an email address or a
          phone number.
        </p>
      )}
      <footer className="agency-form-footer">
        <button className="agency-button" type="button" onClick={cancel}>
          Cancel
        </button>
        <button
          className="agency-button primary"
          type="button"
          disabled={!text}
          onClick={() => create(text)}
        >
          Continue
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </footer>
    </div>
  );
}

function Field({
  kind,
  spec,
  value,
  set,
  book,
  session,
  accountId,
  quickDates,
  term,
}: {
  kind: AmsKind;
  spec: FieldSpec;
  value: unknown;
  set: (value: unknown) => void;
  book: Book;
  session: AgencySession;
  accountId?: string;
  quickDates?: boolean;
  /** The start of the term an expiration date belongs to. */
  term?: string;
}) {
  const id = `agency-field-${spec.key}`;
  const labelId = `${id}-label`;
  const type = spec.type || "text";
  const history = useAccountHistory(
    type.startsWith("document") ? accountId : null,
  );
  const wide =
    spec.span ||
    [
      "account",
      "long",
      "address",
      "lines",
      "facts",
      "policies",
      "documents",
      "tags",
    ].includes(type);
  const linked = [
    "account",
    "policy",
    "document",
    "policies",
    "documents",
  ].includes(type);
  const options: PickerOption[] =
    type === "member"
      ? session.members
          .filter(
            (member) =>
              member.active &&
              // Work goes to someone who can do it.
              (spec.key !== "ownerId" ||
                member.id === value ||
                amsCanWrite(member.role, kind)),
          )
          .map((member) => ({
            id: member.id,
            label: member.name,
            detail:
              member.id === session.actor.userId
                ? `${human(member.role)} · You`
                : human(member.role),
            initials: initialsOf(member.name),
          }))
      : type === "select"
        ? (spec.options || []).map((option) => ({
            id: option,
            label: spec.labels?.[option] || human(option),
          }))
        : linked
          ? (
              book[
                type === "account"
                  ? "accounts"
                  : type.startsWith("polic")
                    ? "policies"
                    : "documents"
              ] || []
            )
              .filter((record) =>
                type === "account"
                  ? !(record as AmsRecord<"accounts">).data.consolidation ||
                    record.id === accountId
                  : "accountId" in record.data &&
                    sameAccount(book, record.data.accountId, accountId),
              )
              .map((record) => recordOption(record))
              .sort((a, b) =>
                type === "account" ? a.label.localeCompare(b.label) : 0,
              )
          : [];
  // Records that belong to an account wait for one to be chosen.
  const needsAccount = linked && type !== "account" && !accountId;
  const noun =
    type === "policy" || type === "policies" ? "policy terms" : "documents";
  const day = today(session.timeZone);
  const quick =
    quickDates &&
    type === "date" &&
    ["dueDate", "followUpDate"].includes(spec.key)
      ? [
          { label: "Today", date: day },
          { label: "Tomorrow", date: plusDays(day, 1) },
          { label: "Next week", date: plusDays(day, 7) },
        ]
      : term && spec.key === "expirationDate"
        ? [
            { label: "6 months", date: addMonths(term, 6) },
            { label: "1 year", date: addMonths(term, 12) },
          ]
        : [];
  const suggested =
    spec.key === "carrier"
      ? carrierNameOptions(book)
      : spec.key === "line"
        ? lineNames
        : null;
  const amount = ["money", "signedMoney", "percent"].includes(type);
  return (
    <div className={`agency-field ${wide ? "agency-span" : ""}`}>
      <label htmlFor={id} id={labelId}>
        {spec.label}
        {spec.required ? " *" : ""}
      </label>
      {!history.ready ? (
        <HistoryStatus history={history} />
      ) : type === "long" ? (
        <textarea
          id={id}
          rows={3}
          value={String(value || "")}
          required={spec.required}
          maxLength={10000}
          onChange={(e) => set(e.target.value)}
        />
      ) : type === "select" && spec.required && options.length <= 4 ? (
        <Choice
          labelledBy={labelId}
          value={String(value || "")}
          options={options}
          onChange={set}
        />
      ) : ["select", "member", "account", "policy", "document"].includes(
          type,
        ) ? (
        <Picker
          id={id}
          labelledBy={labelId}
          label={spec.label}
          value={value ? String(value) : null}
          options={options}
          onChange={set}
          required={spec.required}
          disabled={
            needsAccount || (linked && type !== "account" && !options.length)
          }
          searchable={type === "account" || options.length > 7}
          none={
            spec.required
              ? undefined
              : type === "member"
                ? "Unassigned"
                : type === "account"
                  ? "No account"
                  : type === "policy"
                    ? "No policy term"
                    : "None"
          }
          placeholder={
            needsAccount
              ? "Choose an account first"
              : linked && type !== "account" && !options.length
                ? `No ${noun} on this account`
                : type === "member"
                  ? "Choose a teammate"
                  : `Choose ${spec.label.toLowerCase()}`
          }
          empty={
            type === "account"
              ? "No accounts yet."
              : type === "member"
                ? "No active teammates."
                : "Nothing to choose yet."
          }
        />
      ) : ["policies", "documents"].includes(type) ? (
        <div
          id={id}
          role="group"
          aria-labelledby={labelId}
          className="agency-checklist"
        >
          {options.length ? (
            options.map((option) => (
              <label key={option.id}>
                <input
                  type="checkbox"
                  checked={Array.isArray(value) && value.includes(option.id)}
                  onChange={(e) =>
                    set(
                      e.target.checked
                        ? [...(Array.isArray(value) ? value : []), option.id]
                        : (Array.isArray(value) ? value : []).filter(
                            (id) => id !== option.id,
                          ),
                    )
                  }
                />
                <span>
                  {option.label}
                  {option.detail && <small>{option.detail}</small>}
                </span>
              </label>
            ))
          ) : (
            <small>
              {needsAccount
                ? "Choose an account first."
                : `No ${noun} on this account yet.`}
            </small>
          )}
        </div>
      ) : type === "check" ? (
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          required={spec.required}
          onChange={(e) => set(e.target.checked)}
        />
      ) : type === "address" ? (
        <AddressFields
          id={id}
          label={spec.label}
          value={value as Values}
          set={set}
        />
      ) : ["lines", "facts"].includes(type) ? (
        <Rows spec={spec} value={value} set={set} />
      ) : type === "tags" ? (
        <input
          id={id}
          value={Array.isArray(value) ? value.join(", ") : ""}
          placeholder="Separate tags with commas"
          onChange={(e) =>
            set(
              e.target.value
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean),
            )
          }
        />
      ) : amount ? (
        <div
          className="agency-amount"
          data-unit={type === "percent" ? "%" : "$"}
        >
          <input
            id={id}
            type="number"
            inputMode="decimal"
            placeholder="0.00"
            step="0.01"
            min={type === "signedMoney" ? undefined : 0}
            max={type === "percent" ? 100 : undefined}
            required={spec.required}
            value={typeof value === "number" ? value / 100 : ""}
            onChange={(e) =>
              set(
                e.target.value === ""
                  ? undefined
                  : Math.round(Number(e.target.value) * 100),
              )
            }
          />
        </div>
      ) : (
        <>
          <input
            id={id}
            type={type}
            required={spec.required}
            value={String(value || "")}
            // A carrier or line is typed as before, with the usual names offered.
            list={suggested ? `${id}-names` : undefined}
            autoComplete={suggested ? "off" : undefined}
            onChange={(e) =>
              set(type === "date" ? e.target.value || null : e.target.value)
            }
          />
          {suggested && (
            <datalist id={`${id}-names`}>
              {suggested.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
        </>
      )}
      {quick.length > 0 && (
        <div
          className="agency-quick-dates"
          role="group"
          aria-label={`${spec.label} shortcuts`}
        >
          {quick.map((option) => (
            <button
              key={option.label}
              type="button"
              aria-pressed={value === option.date}
              onClick={() => set(option.date)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {spec.hint && <small>{spec.hint}</small>}
    </div>
  );
}
function Rows({
  spec,
  value,
  set,
}: {
  spec: FieldSpec;
  value: unknown;
  set: (value: unknown) => void;
}) {
  const facts = spec.type === "facts";
  const rows: Values[] = facts
    ? Object.entries((value || {}) as Values).map(([name, detail]) => ({
        name,
        detail,
      }))
    : Array.isArray(value)
      ? value
      : [];
  const keys = facts
    ? ["name", "detail"]
    : ["description", "type", "amountCents"];
  const save = (next: Values[]) =>
    set(
      facts
        ? Object.fromEntries(next.map((row) => [String(row.name), row.detail]))
        : next,
    );
  return (
    <div className="agency-row-editor">
      {rows.map((row, index) => (
        <div className="agency-edit-row" key={index}>
          {keys.map((key) => {
            if (key === "type") return (
              <div className="agency-edit-row-picker" key={key}>
                <Picker
                  id={`${spec.key}-${index}-type`}
                  label={`Item ${index + 1} type`}
                  value={String(row[key] || "premium")}
                  options={["premium", "tax", "fee"].map((v) => ({
                    id: v,
                    label: human(v),
                  }))}
                  onChange={(next) =>
                    save(
                      rows.map((item, i) =>
                        i === index
                          ? { ...item, [key]: next || "premium" }
                          : item,
                      ),
                    )
                  }
                  placeholder="Type"
                />
              </div>
            );
            const name = human(key === "amountCents" ? "amount" : key);
            return (
              <input
                key={key}
                aria-label={`${name} ${index + 1}`}
                placeholder={name}
                required={key === "name" || key === "description"}
                type={key === "amountCents" ? "number" : "text"}
                min={key === "amountCents" ? 0 : undefined}
                step={key === "amountCents" ? "0.01" : undefined}
                value={
                  key === "amountCents"
                    ? Number(row[key] || 0) / 100
                    : String(row[key] || "")
                }
                onChange={(e) =>
                  save(
                    rows.map((item, i) =>
                      i === index
                        ? {
                            ...item,
                            [key]:
                              key === "amountCents"
                                ? Math.round(Number(e.target.value) * 100)
                                : e.target.value,
                          }
                        : item,
                    ),
                  )
                }
              />
            );
          })}
          <button
            type="button"
            aria-label={`Remove item ${index + 1}`}
            onClick={() => save(rows.filter((_, i) => i !== index))}
          >
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      <button
        type="button"
        className="agency-button quiet"
        onClick={() =>
          save([
            ...rows,
            facts
              ? { name: `Fact ${rows.length + 1}`, detail: "" }
              : { description: "", type: "premium", amountCents: 0 },
          ])
        }
      >
        <Plus size={14} />
        Add {facts ? "fact" : "line item"}
      </button>
    </div>
  );
}
