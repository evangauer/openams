"use client";
import { useRef, useState, type RefObject } from "react";
import { ListChecks, Plus, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { brokerWorkflowTitle } from "@openams/contracts";
import { useAccountCommand } from "./account-command";
import { today, type AgencySession, type AmsRecord } from "./model";
import { workdayBy, workdaysAfter } from "./sale-model";

type Step = {
  title: string;
  description: string;
  ownerId: string | null;
  dueDate: string;
  priority: "normal" | "high";
};
/** Each step, and how many working days from today it is due. Staff can change both. */
export const workflowTemplates = {
  renewal: {
    title: "Renewal review",
    steps: [
      ["Review expiring coverage and open service items", 0],
      ["Request updated exposures and loss information", 1],
      ["Review received documents and prepare marketing", 5],
      ["Compare carrier terms and prepare client proposal", 15],
      ["Follow up on client decision and confirm issued terms", 20],
    ],
  },
  // Carriers often give the current broker one to two weeks to respond to a letter.
  broker: {
    title: brokerWorkflowTitle,
    steps: [
      ["Check carrier instructions and prepare the broker letter", 0],
      ["Collect the insured’s signature and file the signed letter", 2],
      ["Submit the letter to the carrier and record submission", 3],
      [
        "Confirm the effective date with the carrier and update the renewal sheet",
        10,
      ],
    ],
  },
  onboarding: {
    title: "New account onboarding",
    steps: [
      ["Confirm legal entities, contacts, and account team", 0],
      ["Collect current policy documents and exposure schedules", 2],
      ["Review coverage needs and open questions", 5],
      ["Confirm next actions with the client", 6],
    ],
  },
  certificate: {
    title: "Certificate request",
    steps: [
      ["Confirm holder, contract requirements, and requested evidence", 0],
      ["Review applicable policies and endorsements", 0],
      ["Prepare and review certificate evidence", 1],
      ["Record delivery and retain the issued document", 1],
    ],
  },
  claim: {
    title: "Claim follow-up",
    steps: [
      ["Record reported loss and applicable policy term", 0],
      ["Confirm carrier reporting and claim reference", 1],
      ["Record adjuster contact and client follow-up", 3],
    ],
  },
} as const;
type Template = keyof typeof workflowTemplates;
/** The steps to start with. Work on a policy is not suggested for after it ends. */
export function workflowSteps(template: Template, day: string, ends?: string) {
  const by = ends && workdayBy(ends);
  // Too late to finish in time: start today.
  const last = ends && by && ends >= day ? (by > day ? by : day) : undefined;
  return workflowTemplates[template].steps.map(([title, days]) => {
    const due = workdaysAfter(day, days);
    return { title, dueDate: last && last < due ? last : due };
  });
}
export function AccountWorkflowLauncher({
  account,
  session,
  saved,
}: {
  account: AmsRecord<"accounts">;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        className="account-text-button"
        onClick={() => setOpen(true)}
      >
        <ListChecks size={14} />
        Start workflow
      </button>
      {open && (
        <WorkflowDialog
          returnFocus={trigger}
          account={account}
          session={session}
          saved={saved}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
export function WorkflowDialog({
  account,
  session,
  saved,
  close,
  policy,
  returnFocus,
}: {
  returnFocus: RefObject<HTMLButtonElement | null>;
  account: AmsRecord<"accounts">;
  session: AgencySession;
  saved: (records: AmsRecord[]) => void;
  close: () => void;
  /** A letter on a renewal sheet concerns one specific term. */
  policy?: AmsRecord<"policies">;
}) {
  const owner =
    account.data.serviceOwnerId ||
    (session.members.some(
      (m) => m.id === session.defaultOwnerId && m.active && m.role !== "viewer",
    )
      ? session.defaultOwnerId
      : null) ||
    session.actor.userId;
  const makeSteps = (template: Template): Step[] =>
    workflowSteps(
      template,
      today(session.timeZone),
      policy?.data.expirationDate,
    ).map((step) => ({
      ...step,
      description: "",
      ownerId: owner,
      priority: "normal",
    }));
  const initial = policy ? "broker" : "renewal";
  const [template, setTemplate] = useState<Template>(initial);
  const [title, setTitle] = useState<string>(workflowTemplates[initial].title);
  const [steps, setSteps] = useState<Step[]>(() => makeSteps(initial));
  const mutation = useAccountCommand(saved);
  const setStep = (index: number, patch: Partial<Step>) =>
    setSteps((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.busy && !mutation.uncertain) close();
      }}
    >
      <DialogContent
        data-brand="openams"
        className="agency-dialog account-profile-dialog"
        onOpenAutoFocus={(event) => {
          // The first control can be the button that removes step 1.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {policy
              ? "Broker of record follow-ups"
              : "Start an account workflow"}
          </DialogTitle>
          <DialogDescription>
            Review the steps, owners, and dates for {account.data.name}
            {policy && ` · ${policy.data.line} · ${policy.data.number}`}. Each
            step becomes an assigned task in Next up.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (
              await mutation.run(() => ({
                id: crypto.randomUUID(),
                action: "account.startWorkflow",
                kind: "accounts",
                recordId: account.id,
                expectedVersion: account.version,
                reason: "",
                data: { title, steps, ...(policy && { policyId: policy.id }) },
              }))
            )
              close();
          }}
        >
          <fieldset
            className="account-profile-form"
            disabled={mutation.busy || mutation.uncertain}
          >
            {!policy && (
              <label>
                Starting template
                <select
                  aria-label="Starting template"
                  value={template}
                  onChange={(e) => {
                    const next = e.target.value as Template;
                    setTemplate(next);
                    setTitle(workflowTemplates[next].title);
                    setSteps(makeSteps(next));
                  }}
                >
                  {Object.entries(workflowTemplates).map(([id, item]) => (
                    <option key={id} value={id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!policy && (
              <label>
                Workflow title
                <input
                  required
                  value={title}
                  maxLength={500}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
            )}
            <p className="account-profile-help">
              Adjust the suggested dates to your agency’s process. These tasks
              track work. Sending messages, issuing documents and binding
              coverage are separate steps.
            </p>
            <ol className="account-workflow-steps">
              {steps.map((step, index) => (
                <li key={index}>
                  <div className="account-workflow-step-heading">
                    <span>Step {index + 1}</span>
                    <button
                      className="agency-icon-button"
                      type="button"
                      aria-label={`Remove step ${index + 1}`}
                      disabled={steps.length === 1}
                      onClick={() =>
                        setSteps((rows) => rows.filter((_, i) => i !== index))
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <label>
                    Task title
                    <input
                      required
                      maxLength={500}
                      value={step.title}
                      onChange={(e) =>
                        setStep(index, { title: e.target.value })
                      }
                    />
                  </label>
                  <div className="account-workflow-step-fields">
                    <label>
                      Assigned to
                      <select
                        aria-label="Assigned to"
                        value={step.ownerId || ""}
                        onChange={(e) =>
                          setStep(index, { ownerId: e.target.value || null })
                        }
                      >
                        <option value="">Unassigned</option>
                        {session.members
                          .filter((member) => member.active)
                          .map((member) => (
                            <option key={member.id} value={member.id}>
                              {member.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Due date
                      <input
                        required
                        type="date"
                        value={step.dueDate}
                        onChange={(e) =>
                          setStep(index, { dueDate: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Priority
                      <select
                        aria-label="Priority"
                        value={step.priority}
                        onChange={(e) =>
                          setStep(index, {
                            priority: e.target.value as Step["priority"],
                          })
                        }
                      >
                        <option value="normal">Normal</option>
                        <option value="high">High</option>
                      </select>
                    </label>
                  </div>
                  <label>
                    Instructions
                    <textarea
                      rows={2}
                      maxLength={10000}
                      value={step.description}
                      onChange={(e) =>
                        setStep(index, { description: e.target.value })
                      }
                    />
                  </label>
                </li>
              ))}
            </ol>
            <button
              className="account-text-button"
              type="button"
              disabled={steps.length >= 30}
              onClick={() =>
                setSteps((rows) => [
                  ...rows,
                  {
                    title: "",
                    description: "",
                    dueDate: rows.at(-1)?.dueDate || today(session.timeZone),
                    ownerId: owner,
                    priority: "normal",
                  },
                ])
              }
            >
              <Plus size={14} />
              Add step
            </button>
          </fieldset>
          {mutation.error && (
            <p className="agency-error" role="alert">
              {mutation.error}
            </p>
          )}
          <div className="account-profile-footer">
            <button
              type="button"
              className="agency-button"
              disabled={mutation.busy || mutation.uncertain}
              onClick={close}
            >
              Cancel
            </button>
            <button className="agency-button primary" disabled={mutation.busy}>
              {mutation.busy
                ? "Starting…"
                : mutation.uncertain
                  ? "Retry same workflow"
                  : `Create ${steps.length} tasks`}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
