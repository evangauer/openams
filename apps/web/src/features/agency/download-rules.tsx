"use client";
import { useEffect, useState } from "react";
import { Settings2 } from "lucide-react";
import {
  AmsWorkspaceProfileSchema,
  type ChangeKind,
  type DownloadRules,
} from "@openams/contracts";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useAccountCommand } from "./account-command";
import { workspaceRecord } from "./agency-profile";
import { kindNames, kindOrder } from "./carrier-change-model";
import type { OpportunityProps } from "./opportunities";
import { request } from "./model";

const meaning: Record<ChangeKind, string> = {
  cancellation:
    "The policy is cancelled from the carrier's date. Nobody is asked first, so look at Recorded by rule every day to reach those clients.",
  reinstatement: "A cancelled policy becomes active again.",
  renewal: "The next term is added as issued. If the expiring policy lists coverages, a person must check the renewal declarations first.",
  new_business:
    "A draft that agrees is recorded as issued. A policy that isn't in OpenAMS yet always waits for a person to choose the account.",
  endorsement: "The premium change is saved on the term.",
};
const none: Record<ChangeKind, boolean> = {
  cancellation: false,
  reinstatement: false,
  renewal: false,
  new_business: false,
  endorsement: false,
};
const chosenIn = (rules?: DownloadRules) =>
  Object.fromEntries(
    kindOrder.map((kind) => [kind, rules?.[kind] === "record"]),
  ) as typeof none;
const same = (a: typeof none, b: typeof none) =>
  kindOrder.every((kind) => a[kind] === b[kind]);

type Layout = { saved: { onArrival?: boolean } | null };

/** Which types of change OpenAMS may record by itself. All are off until chosen. */
export function DownloadRulesButton({
  book,
  saved,
  disabled,
}: Pick<OpportunityProps, "book" | "saved"> & { disabled: boolean }) {
  const setup = workspaceRecord(book);
  const [open, setOpen] = useState(false);
  const on = kindOrder.filter(
    (kind) => setup?.data.downloadRules?.[kind] === "record",
  ).length;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button className="agency-button" disabled={disabled}>
          <Settings2 size={15} /> Automatic recording{on ? ` · ${on} on` : ""}
        </button>
      </DialogTrigger>
      <DialogContent className="agency-dialog">
        <DialogHeader>
          <DialogTitle>Automatic recording</DialogTitle>
          <DialogDescription>
            Choose what OpenAMS records from carrier downloads without asking.
            Everything else waits for a person.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Rules
            key={setup?.version}
            setup={setup}
            saved={(records) => {
              saved(records);
              setOpen(false);
            }}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function Rules({
  setup,
  saved,
}: {
  setup: ReturnType<typeof workspaceRecord>;
  saved: OpportunityProps["saved"];
}) {
  const before = chosenIn(setup?.data.downloadRules);
  const [chosen, choose] = useState(before);
  const [understood, understand] = useState(false);
  const [arrival, setArrival] = useState<"on" | "off" | "none">();
  const mutation = useAccountCommand(saved);
  const locked = mutation.busy || mutation.uncertain;
  useEffect(() => {
    const abort = new AbortController();
    request<Layout>("carrier-files/layout", { signal: abort.signal })
      .then(({ saved: layout }) => {
        if (!abort.signal.aborted)
          setArrival(!layout ? "none" : layout.onArrival ? "on" : "off");
      })
      .catch(() => {});
    return () => abort.abort();
  }, []);
  if (!setup)
    return (
      <p>
        Save your agency&apos;s details and calendar under Settings first. The
        rules are part of them.
      </p>
    );
  const adding = kindOrder.some((kind) => chosen[kind] && !before[kind]);
  const profile = Object.fromEntries(
    Object.keys(AmsWorkspaceProfileSchema.shape)
      .map((key) => [key, setup.data[key as keyof typeof setup.data]])
      .filter(([, value]) => value !== undefined),
  );
  return (
    <form
      className="cc-rules"
      onSubmit={(e) => {
        e.preventDefault();
        void mutation.run(() => ({
          id: crypto.randomUUID(),
          kind: "workspace",
          action: "workspace.configure",
          recordId: setup.id,
          expectedVersion: setup.version,
          data: {
            ...profile,
            downloadRules: Object.fromEntries(
              kindOrder.map((kind) => [kind, chosen[kind] ? "record" : "review"]),
            ),
            calendarAcknowledged: true,
          },
          reason: "Changed which carrier downloads are recorded automatically.",
        }));
      }}
    >
      <fieldset disabled={locked}>
        {kindOrder.map((kind) => (
          <label className="dr-check" key={kind}>
            <input
              type="checkbox"
              checked={chosen[kind]}
              onChange={(e) => {
                choose({ ...chosen, [kind]: e.target.checked });
                understand(false);
              }}
            />
            <span>
              <strong>{kindNames[kind]}</strong>
              <small>{meaning[kind]}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <p>
        A rule records a change only when its policy is found by number, the
        carrier and line agree, its dates fit and nothing else is unclear. The
        history says the rule did it, not a person. Files already checked are not
        gone through again, and a file someone uploads by hand waits for that
        person.
      </p>
      {arrival === "none" && (
        <p className="dr-alert">
          No download layout is loaded, so AL3 files are not read by themselves.
          Until one is, rules apply only to change files from a paired folder or
          direct sender.
        </p>
      )}
      {arrival === "off" && (
        <p className="dr-alert">
          Reading downloads when they arrive is off. Turn it on under Read
          policy changes on any AL3 file, or these rules apply only to change
          files from a paired folder or direct sender.
        </p>
      )}
      {adding && (
        <label className="dr-check">
          <input
            type="checkbox"
            required
            disabled={locked}
            checked={understood}
            onChange={(e) => understand(e.target.checked)}
          />
          <span>
            I understand that these changes are saved on policies without a
            person looking at them first.
          </span>
        </label>
      )}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      <div className="dr-actions">
        {mutation.uncertain ? (
          <button
            type="button"
            className="agency-button"
            disabled={mutation.busy}
            onClick={() => void mutation.retry()}
          >
            Retry same save
          </button>
        ) : (
          <button
            className="agency-button primary"
            disabled={locked || same(chosen, before) || (adding && !understood)}
          >
            {mutation.busy ? "Saving…" : "Save rules"}
          </button>
        )}
      </div>
    </form>
  );
}
